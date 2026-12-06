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
import { Effect, Schema } from "effect";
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
  SlackViewSubmissionPayload,
} from "../types";
import { Host } from "../vocabulary";

const interactiveTags = new Set([
  "button",
  "overflow",
  "select",
  "usersSelect",
  "channelsSelect",
  "conversationsSelect",
  "datepicker",
  "timepicker",
  "modal",
  "textInput",
]);

/** A Slack action could not be acknowledged or a view could not be opened. */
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
  readonly payload: SlackActionPayload;
  readonly view: SlackModalView;
}

const isViewSubmission = (
  payload: SlackInteractionPayload,
): payload is SlackViewSubmissionPayload => payload.body?.type === "view_submission";

const callbackIdOf = (payload: SlackViewSubmissionPayload): string | undefined =>
  payload.payload.callback_id;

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
 * interactive action routing.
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
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
    this.#openModal = options.openModal;
  }

  /** Action ids currently routed by this host. */
  interactionIds(): ReadonlyArray<string> {
    return [...this.#nodesByActionId.keys()];
  }

  /** Replaces the client index whenever a commit changes action ids. */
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
    if (this.#openModal === undefined || this.#interaction === null) return false;
    const payload = this.#interaction;
    if (!("trigger_id" in payload.body)) return false;
    let openingModal = false;
    for (const node of nodes) {
      if (node.tag !== "modal" || node.modalShown) continue;
      node.modalShown = true;
      openingModal = true;
      this.#pendingModals.push({ payload, view: serializeModalView(node) });
    }
    if (openingModal) this.#modalShownFor = payload;
    return openingModal;
  }

  commit(): void {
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
      // Opening a modal is the interaction response. Do not also edit the
      // message, or Slack receives two responses for one interaction.
      if (!openingModal) this.#onCommit?.(serializeBlocks(this.container));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      this.#onCommitError?.(message);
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
    if (inert) this.freeze(nodes);
    return serializeBlocks(this.container);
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
   * Routes a Slack block action or view submission to the rendered handler.
   *
   * Slack requires an acknowledgement within three seconds, so the action is
   * acked before the handler runs and the message is updated or the modal is
   * opened after the commit.
   */
  dispatchInteraction(payload: SlackInteractionPayload): Effect.Effect<boolean> {
    const type = isViewSubmission(payload) ? "view_submission" : "block_action";
    return withSpan(this.#dispatchInteraction(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "slack",
        "arona.interaction.type": type,
      },
    });
  }

  #dispatchInteraction(payload: SlackInteractionPayload): Effect.Effect<boolean> {
    return Effect.gen({ self: this }, function* () {
      const target = this.#interactionTarget(payload);
      if (target === undefined) return false;
      const { node, event } = target;

      yield* Effect.tryPromise({
        try: () => payload.ack(),
        catch: (cause) =>
          new SlackHostError({
            operation: "ack",
            message: "Slack interaction acknowledgement failed",
            cause,
            code: "slack/ack",
            repair:
              "Acknowledge within three seconds; retry the action or check the Bolt middleware.",
          }),
      });

      const handler = node.handlers[event];
      if (!handler || !node.dispatch) return false;

      if (isViewSubmission(payload)) {
        const submitted: SlackModalSubmitPayload = {
          payload,
          values: modalValuesOf(payload),
        };
        this.#interaction = null;
        const before = this.commits;
        const handled = node.dispatch(event, handler, submitted);
        if (!handled) return false;
        yield* this.waitForCommit(before);
        return true;
      }

      this.#interaction = payload;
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
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Slack interaction dispatch failed", cause).pipe(Effect.as(false)),
      ),
    );
  }

  #interactionTarget(
    payload: SlackInteractionPayload,
  ): { readonly node: BotNode; readonly event: string } | undefined {
    if (isViewSubmission(payload)) {
      const callbackId = callbackIdOf(payload);
      if (callbackId === undefined) return undefined;
      const node = this.#nodesByActionId.get(callbackId);
      return node?.tag === "modal" ? { node, event: "submit" } : undefined;
    }
    const actionId = (payload.action as { action_id?: string } | undefined)?.action_id;
    if (typeof actionId !== "string") return undefined;
    const node = this.#nodesByActionId.get(actionId);
    if (node === undefined) return undefined;
    return { node, event: node.tag === "button" ? "click" : "change" };
  }

  #flushModals(pending: ReadonlyArray<PendingModal>): Effect.Effect<void> {
    const open = this.#openModal;
    if (open === undefined) return Effect.void;
    return Effect.forEach(
      pending,
      ({ payload, view }) => {
        if (!("trigger_id" in payload.body)) return Effect.void;
        const triggerId = payload.body.trigger_id;
        if (typeof triggerId !== "string") return Effect.void;
        return open({ triggerId, view }).pipe(
          Effect.catchCause((cause) => Effect.logError("Slack view open failed", cause)),
        );
      },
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
