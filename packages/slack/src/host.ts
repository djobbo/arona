// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import { BotHost as BaseBotHost, type BotNode, TelemetrySpans, withSpan } from "@arona/core";
import { Deferred, Duration, Effect, Schema } from "effect";
import { Renderer } from "@effect/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { actionIdOf, serializeBlocks } from "./serialize";
import { type SlackMessageTarget, MessageTarget } from "./target";
import type { SlackActionPayload, SlackBlock } from "./types";
import { Host } from "./vocabulary";

const interactiveTags = new Set(["button"]);

/** A Slack action could not be acknowledged. */
export class SlackHostError extends Schema.TaggedError<
  SlackHostError,
  { readonly brand: unique symbol }
>()("SlackHostError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface SlackHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: (blocks: ReadonlyArray<SlackBlock>) => void;
}

/**
 * The Slack host: the shared bot node tree plus Block Kit serialization and
 * interactive action routing.
 */
export class SlackHost extends BaseBotHost {
  readonly #onCommit: ((blocks: ReadonlyArray<SlackBlock>) => void) | undefined;
  #nodesByActionId = new Map<string, BotNode>();
  #waiters: Array<Deferred.Deferred<void>> = [];

  commits = 0;

  constructor(options: SlackHostOptions = {}) {
    super({
      name: "slack",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
    });
    this.#onCommit = options.onCommit;
  }

  commit(): void {
    this.commits++;

    this.prepareInteractionIds();
    this.#nodesByActionId.clear();
    for (const node of this.container.descendants()) {
      if (node.tag === "button" && Object.keys(node.handlers).length > 0) {
        this.#nodesByActionId.set(actionIdOf(node), node);
      }
    }

    this.#onCommit?.(serializeBlocks(this.container));

    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) Deferred.doneUnsafe(waiter, Effect.void);
  }

  /** Whether a rendered button owns this Slack `action_id`. */
  handles(actionId: string): boolean {
    return this.#nodesByActionId.has(actionId);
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

  /**
   * Routes a Slack block action to the rendered button handler.
   *
   * Slack requires an acknowledgement within three seconds, so the action is
   * acked before the handler runs and the message is updated.
   */
  dispatchInteraction(payload: SlackActionPayload): Effect.Effect<boolean, unknown> {
    return withSpan(this.#dispatchInteraction(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "slack",
        "arona.interaction.type": "block_action",
      },
    });
  }

  #dispatchInteraction(payload: SlackActionPayload): Effect.Effect<boolean, unknown> {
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
          }),
      });
      const before = this.commits;
      const handled = node.dispatch("click", handler, payload);
      if (!handled) return false;

      yield* this.waitForCommit(before);
      return true;
    });
  }
}

export interface SlackHostLayerOptions {
  readonly prefix?: string | undefined;
}

/** Creates a host wired to a message target. */
export const create = (
  target: SlackMessageTarget,
  options: SlackHostLayerOptions = {},
): SlackHost =>
  new SlackHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    onCommit: (blocks) => target.queue(blocks),
  });

export const layer = (
  options: SlackHostLayerOptions = {},
): Layer.Layer<Host | Renderer.Renderer, never, MessageTarget> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const target = yield* MessageTarget;
      const host = create(target, options);
      const context = yield* Effect.context();
      return Context.add(Context.add(context, Host, host), Renderer.Renderer, { host });
    }),
  );

export const layerFor = (host: SlackHost): Layer.Layer<Host | Renderer.Renderer> =>
  Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
