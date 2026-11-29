import { BotHost as BaseBotHost, TelemetrySpans, withSpan } from "@arona/core";
import { Deferred, Duration, Effect, Match } from "effect";
import { Renderer } from "@effect/ui";
import type { DiscordInteraction } from "./model";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type { DiscordMessageError } from "./errors";
import { type DiscordNode } from "./node";
import type { MessageSnapshot, ModalRequest } from "./types";
import { DiscordMessageTarget, MessageTarget } from "./target";
import { Host } from "./vocabulary";
import type { DiscordWire } from "./wire";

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

export interface DiscordHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  /** Serializer/modal adapter for the target runtime. */
  readonly wire: DiscordWire;
  readonly onCommit?: ((snapshot: MessageSnapshot) => void) | undefined;
}

/**
 * The Discord host: the shared bot node tree plus Components V2 serialization
 * and interaction routing.
 */
export class DiscordHost extends BaseBotHost {
  readonly #onCommit: ((snapshot: MessageSnapshot) => void) | undefined;
  readonly #wire: DiscordWire;
  #nodesByCustomId = new Map<string, DiscordNode>();
  #waiters: Array<Deferred.Deferred<void>> = [];
  #pendingModals: Array<{ readonly interaction: DiscordInteraction; readonly request: ModalRequest }> =
    [];

  interaction: DiscordInteraction | null = null;
  modalShownFor: DiscordInteraction | null = null;
  commits = 0;

  constructor(options: DiscordHostOptions) {
    super({
      name: "discord",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
    });
    this.#onCommit = options.onCommit;
    this.#wire = options.wire;
  }

  commit(): void {
    this.commits++;

    this.prepareInteractionIds();
    this.#nodesByCustomId.clear();
    for (const node of this.container.descendants()) {
      if (node.customId && (node.tag === "modal" || Object.keys(node.handlers).length > 0)) {
        this.#nodesByCustomId.set(node.customId, node);
      }
    }

    let openingModal = false;
    for (const node of this.#wire.collectModals(this.container)) {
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

    // A modal is the interaction response. Do not also edit the message, or
    // Discord will have already acknowledged the interaction when showModal
    // runs.
    if (!openingModal) this.#onCommit?.(this.#wire.serializeMessage(this.container));

    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) Deferred.doneUnsafe(waiter, Effect.void);
  }

  /** Waits until a commit after `after` has run, or the timeout elapses. */
  waitForCommit(after: number, timeoutMs = 100): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.commits > after) return Effect.void;
      const waiter = Deferred.makeUnsafe<void>();
      this.#waiters.push(waiter);
      return Deferred.await(waiter).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(timeoutMs),
          orElse: () => Effect.void,
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#waiters = this.#waiters.filter((candidate) => candidate !== waiter);
          }),
        ),
      );
    });
  }

  /** Routes an interaction to the rendered node that owns it. */
  dispatchInteraction(interaction: DiscordInteraction): Effect.Effect<boolean, DiscordMessageError> {
    const type = Match.value(interaction).pipe(
      Match.when(
        (current) => current.isButton(),
        () => "button",
      ),
      Match.when(
        (current) => current.isAnySelectMenu(),
        () => "select",
      ),
      Match.when(
        (current) => current.isModalSubmit(),
        () => "modal",
      ),
      Match.orElse(() => "unknown"),
    );

    return withSpan(this.#dispatchInteraction(interaction), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "discord",
        "arona.interaction.type": type,
      },
    });
  }

  #dispatchInteraction(
    interaction: DiscordInteraction,
  ): Effect.Effect<boolean, DiscordMessageError> {
    return Effect.suspend(() => {
      if (!("customId" in interaction)) return Effect.succeed(false);

      const event = interaction.isButton()
        ? "click"
        : interaction.isAnySelectMenu()
          ? "change"
          : interaction.isModalSubmit()
            ? "submit"
            : undefined;
      if (event === undefined) return Effect.succeed(false);

      const customId = interaction.customId;
      if (customId === undefined) return Effect.succeed(false);
      const node = this.#nodesByCustomId.get(customId);
      if (!node) return Effect.succeed(false);

      const handler = node.handlers[event];
      if (!handler || !node.dispatch) {
        if (interaction.isModalSubmit() && interaction.isRepliable()) {
          return this.#acknowledge(interaction).pipe(Effect.as(false));
        }
        return Effect.succeed(false);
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

      return Effect.gen({ self: this }, function* () {
        yield* this.waitForCommit(before);
        this.interaction = null;

        if (this.modalShownFor === interaction) {
          this.modalShownFor = null;
          yield* this.#flushModals;
          return true;
        }

        yield* this.#acknowledge(interaction);
        return true;
      });
    });
  }

  readonly #flushModals: Effect.Effect<void, DiscordMessageError> = Effect.suspend(() => {
      const pending = this.#pendingModals;
      this.#pendingModals = [];
      return Effect.forEach(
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
      );
    });

  #acknowledge(interaction: DiscordInteraction): Effect.Effect<void, DiscordMessageError> {
    return Effect.suspend(() => {
      if (!interaction.isRepliable() || interaction.replied || interaction.deferred) {
        return Effect.void;
      }
      return interaction.deferUpdate.pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Failed to acknowledge interaction", cause),
        ),
      );
    });
  }
}

export interface DiscordHostLayerOptions {
  readonly prefix?: string | undefined;
  readonly wire: DiscordWire;
}

/** Creates a host wired to a message target. */
export const create = (target: DiscordMessageTarget, options: DiscordHostLayerOptions): DiscordHost =>
  new DiscordHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    wire: options.wire,
    onCommit: (snapshot) => target.queue(snapshot),
  });

export const layer = (
  options: DiscordHostLayerOptions,
): Layer.Layer<Host | Renderer.Renderer, never, MessageTarget> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const target = yield* MessageTarget;
      const host = create(target, options);
      const context = yield* Effect.context();
      return Context.add(Context.add(context, Host, host), Renderer.Renderer, { host });
    }),
  );

export const layerFor = (host: DiscordHost): Layer.Layer<Host | Renderer.Renderer> =>
  Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
