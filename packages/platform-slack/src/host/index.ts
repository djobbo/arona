// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import {
  BotHost as BaseBotHost,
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
import { actionIdOf, serializeBlocks } from "../serialize";
import { type SlackMessageTarget, MessageTarget } from "./target";
import type { SlackActionPayload, SlackBlock } from "../types";
import { Host } from "../vocabulary";

const interactiveTags = new Set(["button"]);

/** A Slack action could not be acknowledged. */
export class SlackHostError extends Schema.TaggedError<
  SlackHostError,
  { readonly brand: unique symbol }
>()("SlackHostError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
}) {}

export interface SlackHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: (blocks: ReadonlyArray<SlackBlock>) => void;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
}

/**
 * The Slack host: the shared bot node tree plus Block Kit serialization and
 * interactive action routing.
 */
export class SlackHost extends BaseBotHost {
  readonly #onCommit: ((blocks: ReadonlyArray<SlackBlock>) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  #nodesByActionId = new Map<string, BotNode>();
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;

  constructor(options: SlackHostOptions = {}) {
    super({
      name: "slack",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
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

  commit(): void {
    const nodes = this.nodes();
    const invalid = this.prepareInteractionIds(nodes);
    this.#nodesByActionId.clear();
    for (const node of nodes) {
      if (node.tag === "button" && Object.keys(node.handlers).length > 0) {
        this.#nodesByActionId.set(actionIdOf(node), node);
      }
    }
    if (invalid !== undefined) {
      this.#onCommitError?.(invalid);
    } else {
      try {
        this.#onCommit?.(serializeBlocks(this.container));
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        this.#onCommitError?.(message);
      }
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

  /** Whether a rendered button owns this Slack `action_id`. */
  handles(actionId: string): boolean {
    return this.#nodesByActionId.has(actionId);
  }

  /**
   * Routes a Slack block action to the rendered button handler.
   *
   * Slack requires an acknowledgement within three seconds, so the action is
   * acked before the handler runs and the message is updated.
   */
  dispatchInteraction(payload: SlackActionPayload): Effect.Effect<boolean> {
    return withSpan(this.#dispatchInteraction(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "slack",
        "arona.interaction.type": "block_action",
      },
    });
  }

  #dispatchInteraction(payload: SlackActionPayload): Effect.Effect<boolean> {
    return Effect.gen({ self: this }, function* () {
      const actionId = (payload.action as { action_id?: string } | undefined)?.action_id;
      if (typeof actionId !== "string") return false;

      const node = this.#nodesByActionId.get(actionId);
      if (!node) return false;

      const handler = node.handlers["click"];
      if (!handler || !node.dispatch) return false;

      yield* Effect.tryPromise({
        try: () => payload.ack(),
        catch: (cause) =>
          new SlackHostError({
            operation: "ack",
            message: "Slack action acknowledgement failed",
            cause,
            code: "slack/ack",
            repair:
              "Acknowledge within three seconds; retry the action or check the Bolt middleware.",
          }),
      });
      const before = this.commits;
      const handled = node.dispatch("click", handler, payload);
      if (!handled) return false;

      yield* this.waitForCommit(before);
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Slack interaction dispatch failed", cause).pipe(Effect.as(false)),
      ),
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
  static layerFor(host: SlackHost): Layer.Layer<Host | Renderer.Renderer> {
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
    onCommit: (blocks) => target.queue(blocks),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}
