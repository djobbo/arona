// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import {
  BotHost as BaseBotHost,
  MessageErrorCode,
  MessageRepair,
  TelemetrySpans,
  fingerprintNodes,
  messageTargetError,
  withSpan,
} from "@arona/core";
import { Effect } from "effect";
import { Renderer } from "effect/ui";
import { DiscordInteractionKind, discordInteractionKind, type DiscordInteraction } from "../model";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type { DiscordMessageError } from "../errors";
import { type DiscordNode } from "../node";
import type { MessageSnapshot, ModalRequest } from "../types";
import { nodeWire } from "../wire/node";
import { type DiscordMessageTarget, MessageTarget } from "./target";
import { Host } from "../vocabulary";
import type { DiscordWire } from "../wire";

const dispatchEvent = (interaction: DiscordInteraction): string | undefined =>
  DiscordInteractionKind.$match(discordInteractionKind(interaction), {
    Button: () => "click",
    Select: () => "change",
    Modal: () => "submit",
    Command: () => undefined,
    Autocomplete: () => undefined,
    Unknown: () => undefined,
  });

const interactiveTags = new Set([
  "button",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
  "modal",
  "textInput",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
]);

/** Discord rejects a `custom_id` longer than 100 characters. */
const MAX_CUSTOM_ID_LENGTH = 100;

export interface DiscordHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: ((snapshot: MessageSnapshot) => void) | undefined;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
}

interface PendingModal {
  readonly interaction: DiscordInteraction;
  readonly request: ModalRequest;
}

const flushPendingModals = (
  pending: ReadonlyArray<PendingModal>,
): Effect.Effect<void, DiscordMessageError> =>
  Effect.suspend(() =>
    Effect.forEach(
      pending,
      ({ interaction, request }) => {
        if (
          !interaction.isRepliable() ||
          interaction.isModalSubmit() ||
          (typeof interaction.isAutocomplete === "function" && interaction.isAutocomplete())
        ) {
          return Effect.void;
        }
        return interaction.showModal(request.builder).pipe(Effect.asVoid);
      },
      { discard: true },
    ),
  );

/**
 * The Discord host: the shared bot node tree plus Components V2 serialization
 * and interaction routing.
 */
export class DiscordHost extends BaseBotHost {
  readonly #onCommit: ((snapshot: MessageSnapshot) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  readonly #wire: DiscordWire;
  #nodesByCustomId = new Map<string, DiscordNode>();
  #pendingModals: Array<PendingModal> = [];
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;

  interaction: DiscordInteraction | null = null;
  modalShownFor: DiscordInteraction | null = null;

  constructor(options: DiscordHostOptions, wire: DiscordWire = nodeWire) {
    super({
      name: "discord",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
      maxInteractionIdLength: MAX_CUSTOM_ID_LENGTH,
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
    this.#wire = wire;
  }

  #indexInteractiveNodes(nodes: ReadonlyArray<DiscordNode>): void {
    this.#nodesByCustomId.clear();
    for (const node of nodes) {
      if (node.customId && (node.tag === "modal" || Object.keys(node.handlers).length > 0)) {
        this.#nodesByCustomId.set(node.customId, node);
      }
    }
  }

  #collectPendingModals(nodes: ReadonlyArray<DiscordNode>): boolean {
    let openingModal = false;
    for (const node of this.#wire.collectModals(this.container, nodes)) {
      if (node.modalShown) continue;
      node.modalShown = true;
      const interaction = this.interaction;
      if (interaction !== null) {
        openingModal = true;
        this.#pendingModals.push({
          interaction,
          request: { node, builder: this.#wire.buildModal(node) },
        });
      }
      this.modalShownFor = this.interaction;
    }
    return openingModal;
  }

  /** Custom ids currently routed by this host. */
  interactionIds(): ReadonlyArray<string> {
    return [...this.#nodesByCustomId.keys()];
  }

  /** Replaces the client index whenever a commit changes custom ids. */
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#indexListener = listener;
    listener(this.interactionIds());
  }

  commit(): void {
    // One traversal feeds ids, routing, modal collection and the fingerprint.
    const nodes = this.nodes();
    const invalid = this.prepareInteractionIds(nodes);
    this.#indexInteractiveNodes(nodes);
    if (invalid !== undefined) {
      this.#onCommitError?.(invalid);
      this.#indexListener?.(this.interactionIds());
      this.recordCommit();
      return;
    }

    try {
      const openingModal = this.#collectPendingModals(nodes);
      // A modal is the interaction response. Do not also edit the message, or
      // Discord will have already acknowledged the interaction when showModal
      // runs.
      if (!openingModal) {
        const snapshot = this.#wire.serializeMessage(this.container);
        this.#onCommit?.({ ...snapshot, fingerprint: fingerprintNodes(nodes) });
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.#onCommitError?.(message);
    }
    this.#indexListener?.(this.interactionIds());
    this.recordCommit();
  }

  /**
   * The message payload for the current tree, without sending it. With
   * `inert`, controls render disabled, for a historical copy a live root
   * cannot route.
   */
  snapshot(inert = false): MessageSnapshot {
    const nodes = this.nodes();
    if (inert) this.freeze(nodes);
    return { ...this.#wire.serializeMessage(this.container), fingerprint: fingerprintNodes(nodes) };
  }

  /** Routes an interaction to the rendered node that owns it. */
  dispatchInteraction(
    interaction: DiscordInteraction,
  ): Effect.Effect<boolean, DiscordMessageError> {
    const type = DiscordInteractionKind.$match(discordInteractionKind(interaction), {
      Button: () => "button",
      Select: () => "select",
      Modal: () => "modal",
      Command: () => "command",
      Autocomplete: () => "autocomplete",
      Unknown: () => "unknown",
    });

    return withSpan(this.#dispatchInteraction(interaction), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "discord",
        "arona.interaction.type": type,
      },
    });
  }

  #missingHandler(interaction: DiscordInteraction): Effect.Effect<boolean, DiscordMessageError> {
    if (interaction.isModalSubmit() && interaction.isRepliable()) {
      return this.#acknowledge(interaction).pipe(Effect.as(false));
    }
    return Effect.succeed(false);
  }

  #finishDispatch(
    interaction: DiscordInteraction,
    before: number,
  ): Effect.Effect<boolean, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      yield* this.waitForCommit(before);
      this.interaction = null;

      if (this.modalShownFor === interaction) {
        this.modalShownFor = null;
        const pending = this.#pendingModals;
        this.#pendingModals = [];
        yield* flushPendingModals(pending);
        return true;
      }

      yield* this.#acknowledge(interaction);
      return true;
    });
  }

  #interactionTarget(
    interaction: DiscordInteraction,
  ): { readonly node: DiscordNode; readonly event: string } | undefined {
    if (!("customId" in interaction)) return undefined;
    const event = dispatchEvent(interaction);
    if (event === undefined) return undefined;
    const customId = interaction.customId;
    if (customId === undefined) return undefined;
    const node = this.#nodesByCustomId.get(customId);
    if (node === undefined) return undefined;
    return { node, event };
  }

  #dispatchInteraction(
    interaction: DiscordInteraction,
  ): Effect.Effect<boolean, DiscordMessageError> {
    return Effect.suspend(() => {
      const target = this.#interactionTarget(interaction);
      if (target === undefined) return Effect.succeed(false);
      const { node, event } = target;

      const handler = node.handlers[event];
      if (!handler || !node.dispatch) {
        return this.#missingHandler(interaction);
      }

      const payload =
        interaction.isModalSubmit() && node.tag === "modal"
          ? { interaction, ...this.#wire.modalValues(node, interaction) }
          : interaction;

      this.interaction = interaction;
      const before = this.commits;
      const handled = node.dispatch(event, handler, payload);
      if (!handled) {
        this.interaction = null;
        return Effect.succeed(false);
      }

      return this.#finishDispatch(interaction, before);
    });
  }

  #acknowledge(interaction: DiscordInteraction): Effect.Effect<void, DiscordMessageError> {
    return Effect.suspend(() => {
      if (!interaction.isRepliable() || interaction.replied || interaction.deferred) {
        return Effect.void;
      }
      return interaction.deferUpdate.pipe(
        Effect.catchCause((cause) => Effect.logError("Failed to acknowledge interaction", cause)),
      );
    });
  }

  /**
   * Provides this host and the Effect UI renderer for a `MessageTarget`.
   * `mountMessage` builds this layer; use it directly when composing hosts.
   */
  static layer(
    options: DiscordHostLayerOptions,
  ): Layer.Layer<Host | Renderer.Renderer, never, MessageTarget> {
    return Layer.effectContext(
      Effect.gen(function* () {
        const target = yield* MessageTarget;
        const host = create(target, options);
        const context = yield* Effect.context();
        return Context.add(Context.add(context, Host, host), Renderer.Renderer, { host });
      }),
    );
  }

  /** Provides an existing host instance and the renderer. */
  static layerFrom(host: DiscordHost): Layer.Layer<Host | Renderer.Renderer> {
    return Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
  }
}

export type DiscordHostLayerOptions = Omit<DiscordHostOptions, "onCommit" | "onCommitError">;

/** Creates a host wired to a message target. */
export function create(
  target: DiscordMessageTarget,
  options: DiscordHostLayerOptions,
): DiscordHost {
  return new DiscordHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    onCommit: (snapshot) => target.queue(snapshot),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}

/** Creates a host for rendering one snapshot without a live target. */
export function createCapture(wire: DiscordWire): DiscordHost {
  return new DiscordHost({}, wire);
}

/** Creates a host for a specific wire; used by the Worker renderer. */
export function createWithWire(
  target: DiscordMessageTarget,
  wire: DiscordWire,
  options: DiscordHostLayerOptions = {},
): DiscordHost {
  return new DiscordHost(
    {
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      onCommit: (snapshot) => target.queue(snapshot),
      onCommitError: (message) =>
        target.fail(
          messageTargetError(
            message,
            new Error(message),
            MessageErrorCode.send,
            MessageRepair.send,
          ),
        ),
    },
    wire,
  );
}
