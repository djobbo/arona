// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import {
  BotHost as BaseBotHost,
  CodedErrorFields,
  MessageErrorCode,
  MessageRepair,
  messageTargetError,
  type BotNode,
  TelemetrySpans,
  withSpan,
} from "@arona/core";
import { Effect, Match, Schema } from "effect";
import { Renderer } from "effect/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { actionIdOf, serializeBlocks, serializeModalView } from "../serialize";
import { type SlackMessageTarget, MessageTarget } from "./target";
import type {
  SlackActionPayload,
  SlackBlock,
  SlackInteractionPayload,
  SlackModalSubmitPayload,
  SlackModalValues,
  SlackModalView,
  SlackOpenViewRequest,
  SlackOptionsPayload,
  SlackViewClosedPayload,
  SlackViewSubmissionPayload,
} from "../types";
import { Host } from "../vocabulary";
import type { SlackError } from "../transport";

const interactiveTags = new Set([
  "button",
  "overflow",
  "select",
  "multiSelect",
  "externalSelect",
  "multiExternalSelect",
  "usersSelect",
  "multiUsersSelect",
  "channelsSelect",
  "multiChannelsSelect",
  "conversationsSelect",
  "multiConversationsSelect",
  "datepicker",
  "timepicker",
  "radioGroup",
  "checkboxGroup",
  "modal",
  "textInput",
]);

/** Slack rejects an `action_id` longer than 255 characters. */
const MAX_ACTION_ID_LENGTH = 255;

/** A modal could not be acknowledged or opened. */
export class SlackHostError extends Schema.TaggedError<
  SlackHostError,
  { readonly brand: unique symbol }
>()("SlackHostError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}

export interface SlackHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: (blocks: ReadonlyArray<SlackBlock>) => void;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
  /** Opens a rendered modal. Rendering needs a Slack client to supply it. */
  readonly openModal?:
    | ((request: SlackOpenViewRequest) => Effect.Effect<void, SlackHostError>)
    | undefined;
}

interface PendingModal {
  readonly triggerId: string;
  readonly view: SlackModalView;
}

const triggerIdOf = (payload: SlackActionPayload): string | undefined => {
  const value = payload.body.trigger_id;
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const callbackIdOf = (
  payload: SlackViewSubmissionPayload | SlackViewClosedPayload,
): string | undefined => payload.payload.callback_id ?? payload.body.view?.callback_id;

/** Flattens a view's per-block state into one map keyed by action id. */
const modalValuesOf = (payload: SlackViewSubmissionPayload): SlackModalValues => {
  const values: Record<string, SlackModalValues[string]> = {};
  const state = payload.body.view?.state?.values;
  if (state === undefined) return values;
  for (const block of Object.values(state)) Object.assign(values, block);
  return values;
};

/**
 * The Slack host: the shared bot node tree plus Block Kit serialization and
 * interactive action and view routing.
 */
export class SlackHost extends BaseBotHost {
  readonly #onCommit: ((blocks: ReadonlyArray<SlackBlock>) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  readonly #openModal: SlackHostOptions["openModal"];
  #nodesByActionId = new Map<string, BotNode>();
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;
  #pendingModals: Array<PendingModal> = [];
  #modalShownFor: SlackActionPayload | null = null;
  #interaction: SlackActionPayload | null = null;

  constructor(options: SlackHostOptions = {}) {
    super({
      name: "slack",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
      maxInteractionIdLength: MAX_ACTION_ID_LENGTH,
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
    this.#openModal = options.openModal;
  }

  /** Action and callback ids currently routed by this host. */
  interactionIds(): ReadonlyArray<string> {
    return [...this.#nodesByActionId.keys()];
  }

  /** Replaces the client index whenever a commit changes interaction ids. */
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#indexListener = listener;
    listener(this.interactionIds());
  }

  #indexInteractiveNodes(nodes: ReadonlyArray<BotNode>): void {
    this.#nodesByActionId.clear();
    for (const node of nodes) {
      if (node.tag === "modal") {
        this.#nodesByActionId.set(actionIdOf(node), node);
        continue;
      }
      if (!interactiveTags.has(node.tag)) continue;
      if (Object.keys(node.handlers).length > 0) {
        this.#nodesByActionId.set(actionIdOf(node), node);
      }
    }
  }

  #collectPendingModals(nodes: ReadonlyArray<BotNode>): boolean {
    const interaction = this.#interaction;
    if (this.#openModal === undefined || interaction === null) return false;
    const triggerId = triggerIdOf(interaction);
    if (triggerId === undefined) return false;
    let openingModal = false;
    for (const node of nodes) {
      if (node.tag !== "modal" || node.modalShown) continue;
      node.modalShown = true;
      openingModal = true;
      this.#pendingModals.push({ triggerId, view: serializeModalView(node) });
    }
    if (openingModal) this.#modalShownFor = interaction;
    return openingModal;
  }

  commit(): void {
    const nodes = this.nodes();
    const invalid = this.prepareInteractionIds(nodes);
    if (invalid !== undefined) {
      // The message was not painted, so keep the index that belongs to the
      // displayed tree. Indexing the new tree would route clicks to controls
      // the user cannot see.
      this.#onCommitError?.(invalid);
      this.recordCommit();
      return;
    }

    try {
      const blocks = serializeBlocks(this.container);
      this.#indexInteractiveNodes(nodes);
      // The message edit is chat.update and the modal is views.open: two
      // separate Web API calls, so both are published from one commit.
      this.#collectPendingModals(nodes);
      this.#onCommit?.(blocks);
    } catch (cause) {
      this.#onCommitError?.(cause instanceof Error ? cause.message : String(cause));
    }
    this.#indexListener?.(this.interactionIds());
    this.recordCommit();
  }

  /**
   * The Block Kit payload for the current tree, without sending it. With
   * `inert`, controls render disabled, for a historical copy a live root
   * cannot route.
   */
  snapshot(inert = false): ReadonlyArray<SlackBlock> {
    const nodes = this.nodes();
    if (!inert) return serializeBlocks(this.container);
    // `freeze` mutates the live tree, so restore the props after serializing a
    // historical copy; a read-only projection must not disable live controls.
    const saved = nodes.map((node) => [node, node.props] as const);
    this.freeze(nodes);
    try {
      return serializeBlocks(this.container);
    } finally {
      for (const [node, props] of saved) node.props = props;
    }
  }

  /** The view for the first rendered modal, if the tree contains one. */
  modalView(): SlackModalView | undefined {
    const modal = this.nodes().find((node) => node.tag === "modal");
    return modal === undefined ? undefined : serializeModalView(modal);
  }

  /** Whether a rendered control or modal owns this Slack id. */
  handles(actionId: string): boolean {
    return this.#nodesByActionId.has(actionId);
  }

  /**
   * Routes a Slack block action, view submission, view close or options
   * request to the rendered handler.
   *
   * Slack requires an acknowledgement within three seconds, so the action is
   * acked before the handler runs and the message is updated or the modal is
   * opened after the commit.
   */
  dispatchInteraction(payload: SlackInteractionPayload): Effect.Effect<boolean> {
    const type = Match.value(payload).pipe(
      Match.tag("view_submission", () => "view_submission"),
      Match.tag("view_closed", () => "view_closed"),
      Match.tag("options", () => "options"),
      Match.tag("slash_command", () => "slash_command"),
      Match.orElse(() => "block_action"),
    );
    return withSpan(this.#dispatchInteraction(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "slack",
        "arona.interaction.type": type,
      },
    });
  }

  #dispatchInteraction(payload: SlackInteractionPayload): Effect.Effect<boolean> {
    return Match.value(payload).pipe(
      Match.tag("view_submission", (submission) => this.#dispatchViewSubmission(submission)),
      Match.tag("view_closed", (closed) => this.#dispatchViewClosed(closed)),
      Match.tag("options", (options) => this.#dispatchOptions(options)),
      Match.tag("slash_command", () => Effect.succeed(false)),
      Match.orElse((action) => this.#dispatchAction(action)),
      Effect.catchCause((cause) =>
        Effect.logError("Slack interaction dispatch failed", cause).pipe(Effect.as(false)),
      ),
    );
  }

  #dispatchAction(payload: SlackActionPayload): Effect.Effect<boolean, SlackError> {
    return Effect.gen({ self: this }, function* () {
      const actionId = payload.action.action_id;
      const node = actionId.length === 0 ? undefined : this.#nodesByActionId.get(actionId);
      if (node === undefined || node.tag === "modal") return false;
      const event = node.tag === "button" ? "click" : "change";
      const handler = node.handlers[event];
      if (handler === undefined || node.dispatch === null) return false;

      yield* payload.ack;
      this.#interaction = payload;
      this.#modalShownFor = null;
      this.#pendingModals = [];
      const before = this.commits;
      const handled = node.dispatch(event, handler, payload);
      if (!handled) {
        this.#interaction = null;
        this.#modalShownFor = null;
        this.#pendingModals = [];
        return false;
      }

      yield* this.waitForCommit(before);
      this.#interaction = null;

      if (this.#modalShownFor === payload) {
        this.#modalShownFor = null;
        const pending = this.#pendingModals;
        this.#pendingModals = [];
        yield* this.#flushModals(pending);
      }
      return true;
    });
  }

  #dispatchViewSubmission(payload: SlackViewSubmissionPayload): Effect.Effect<boolean, SlackError> {
    return Effect.gen({ self: this }, function* () {
      const callbackId = callbackIdOf(payload);
      if (callbackId === undefined) return false;
      const node = this.#nodesByActionId.get(callbackId);
      if (node === undefined || node.tag !== "modal") return false;
      const handler = node.handlers["submit"];
      if (handler === undefined || node.dispatch === null) return false;

      yield* payload.ack;
      const submitted: SlackModalSubmitPayload = { payload, values: modalValuesOf(payload) };
      this.#interaction = null;
      const before = this.commits;
      const handled = node.dispatch("submit", handler, submitted);
      if (!handled) return false;
      yield* this.waitForCommit(before);
      return true;
    });
  }

  #dispatchViewClosed(payload: SlackViewClosedPayload): Effect.Effect<boolean, SlackError> {
    return Effect.gen({ self: this }, function* () {
      const callbackId = callbackIdOf(payload);
      if (callbackId === undefined) return false;
      const node = this.#nodesByActionId.get(callbackId);
      if (node === undefined || node.tag !== "modal") return false;
      const handler = node.handlers["close"];
      if (handler === undefined || node.dispatch === null) return false;

      yield* payload.ack;
      const before = this.commits;
      const handled = node.dispatch("close", handler, { payload });
      if (!handled) return false;
      yield* this.waitForCommit(before);
      return true;
    });
  }

  #dispatchOptions(payload: SlackOptionsPayload): Effect.Effect<boolean, SlackError> {
    return Effect.gen({ self: this }, function* () {
      const actionId = payload.body.action_id;
      if (actionId === undefined || actionId.length === 0) return false;
      const node = this.#nodesByActionId.get(actionId);
      if (node === undefined) return false;
      const handler = node.handlers["options"];
      if (handler === undefined || node.dispatch === null) return false;

      yield* payload.ack;
      const before = this.commits;
      const handled = node.dispatch("options", handler, payload);
      if (!handled) return false;
      yield* this.waitForCommit(before);
      return true;
    });
  }

  #flushModals(pending: ReadonlyArray<PendingModal>): Effect.Effect<void> {
    const open = this.#openModal;
    if (open === undefined) return Effect.void;
    return Effect.forEach(
      pending,
      ({ triggerId, view }) =>
        open({ triggerId, view }).pipe(
          Effect.catchCause((cause) => Effect.logError("Slack view open failed", cause)),
        ),
      { discard: true },
    );
  }

  /** Provides this host and the Effect UI renderer for a `MessageTarget`. */
  static layer(
    options: SlackHostLayerOptions = {},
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
  static layerFrom(host: SlackHost): Layer.Layer<Host | Renderer.Renderer> {
    return Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
  }
}

export type SlackHostLayerOptions = Omit<SlackHostOptions, "onCommit" | "onCommitError">;

/** Creates a host for rendering one snapshot without a live target. */
export function createCapture(): SlackHost {
  return new SlackHost();
}

/** Creates a host wired to a message target. */
export function create(target: SlackMessageTarget, options: SlackHostLayerOptions = {}): SlackHost {
  return new SlackHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ...(options.openModal === undefined ? {} : { openModal: options.openModal }),
    onCommit: (blocks) => target.queue(blocks),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}
