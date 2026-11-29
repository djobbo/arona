import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "@arona/core";
import { App, type AppOptions } from "@slack/bolt";
import { Cause, Effect, Schema } from "effect";
import type {
  SlackActionPayload,
  SlackMessageEvent,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackWebClient,
} from "./types";

/** A Slack client operation failed. */
export class SlackClientError extends Schema.TaggedError<SlackClientError, { readonly brand: unique symbol }>()("SlackClientError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** The root capabilities the client needs to route interactions. */
export interface SlackMessageRootLike {
  readonly uuid: string;
  readonly host: { handles(actionId: string): boolean };
  interactionListener(payload: SlackActionPayload): Effect.Effect<void, unknown>;
  readonly close: Effect.Effect<void>;
}

export interface AronaSlackClientOptions extends AppOptions {}

const isSlackActionPayload = (value: unknown): value is SlackActionPayload =>
  typeof value === "object" &&
  value !== null &&
  "action" in value &&
  typeof value.action === "object" &&
  value.action !== null &&
  "action_id" in value.action &&
  typeof value.action.action_id === "string" &&
  "ack" in value &&
  typeof value.ack === "function";

/**
 * A Slack app that owns Arona rendered message roots and routes Block Kit
 * actions to the button handlers of the matching message.
 *
 * It also attaches itself to every incoming message as `message.arona`, so
 * `renderMessage(message, ...)` can find the Web API client.
 */
export class AronaSlackClient {
  readonly #app: App;
  readonly #interactionRoots = new Map<string, SlackMessageRootLike>();

  constructor(options: AronaSlackClientOptions = {}) {
    this.#app = new App(options);

    this.#app.use((args) =>
      Effect.runPromise(
        this.#middleware(
          args as {
            message?: SlackMessageEvent;
            event?: { type?: string };
            body?: { type?: string };
            next: () => Promise<void>;
          },
        ),
      ),
    );

    this.#app.action(/.*/, (args) => {
      if (!isSlackActionPayload(args)) return Promise.resolve();
      return Effect.runPromise(this.handleAction(args));
    });

    this.#app.error((error) => {
      const failure = Effect.gen(function* () {
        yield* count(TelemetryMetrics.operationErrors, 1, {
          "messaging.system": "slack",
          "arona.operation": "bolt",
          "error.type": error.name,
        });
        yield* Effect.logError("Slack Bolt error", error);
      });
      return Effect.runPromise(failure);
    });
  }

  /** The underlying Bolt app, for integrations that still need it. */
  get app(): App {
    return this.#app;
  }

  /** Registers an Effect-native message listener. */
  message(
    pattern: string | RegExp,
    handler: (args: { readonly message: SlackMessageEvent }) => Effect.Effect<void, unknown>,
  ): this {
    this.#app.message(pattern, (args) =>
      Effect.runPromise(handler(args as { readonly message: SlackMessageEvent })),
    );
    return this;
  }

  /** An Effect-native adapter over Bolt's Web API client. */
  get webClient(): SlackWebClient {
    const client = this.#app.client;
    return {
      chat: {
        postMessage: (request: SlackPostMessageRequest) =>
          Effect.tryPromise({
            try: () => client.chat.postMessage(request),
            catch: (cause) =>
              new SlackClientError({
                operation: "chat.postMessage",
                message: "Slack chat.postMessage failed",
                cause,
              }),
          }),
        update: (request: SlackUpdateRequest) =>
          Effect.tryPromise({
            try: () => client.chat.update(request),
            catch: (cause) =>
              new SlackClientError({
                operation: "chat.update",
                message: "Slack chat.update failed",
                cause,
              }),
          }),
      },
    };
  }

  #middleware(args: {
    readonly message?: SlackMessageEvent;
    readonly event?: { readonly type?: string };
    readonly body?: { readonly type?: string };
    readonly next: () => Promise<void>;
  }): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const message = args.message;
      if (message !== undefined) {
        (
          message as SlackMessageEvent & {
            arona?: { readonly client: AronaSlackClient };
          }
        ).arona = { client: this };
      }

      const event = args.event?.type ?? args.body?.type ?? "unknown";
      yield* withSpan(
        Effect.tryPromise({
          try: () => args.next(),
          catch: (cause) =>
            new SlackClientError({
              operation: "middleware",
              message: "Slack middleware failed",
              cause,
            }),
        }),
        TelemetrySpans.slackEvent,
        {
          kind: "consumer",
          attributes: {
            "messaging.system": "slack",
            "arona.slack.event": event,
          },
        },
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Slack middleware failed", Cause.squash(cause)),
        ),
      );
    });
  }

  /** Routes a block action to the owning rendered message. */
  handleAction(payload: SlackActionPayload): Effect.Effect<void> {
    return withSpan(
      Effect.gen({ self: this }, function* () {
        const actionId =
          "action_id" in payload.action && typeof payload.action.action_id === "string"
            ? payload.action.action_id
            : undefined;
        let handled = false;

        if (actionId !== undefined && actionId.length > 0) {
          for (const root of this.#interactionRoots.values()) {
            if (!root.host.handles(actionId)) continue;
            yield* root.interactionListener(payload);
            handled = true;
            break;
          }
        }

        if (!handled) {
          // Slack expects every block action to be acknowledged, even when no
          // rendered message owns it.
          yield* Effect.tryPromise({
            try: () => payload.ack(),
            catch: (cause) =>
              new SlackClientError({
                operation: "ack",
                message: "Slack action acknowledgement failed",
                cause,
              }),
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("Slack action acknowledgement failed", Cause.squash(cause)),
            ),
          );
        }

        yield* count(TelemetryMetrics.interactions, 1, {
          "messaging.system": "slack",
          "arona.interaction.type": "block_action",
          "arona.handled": handled,
        });
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Slack action failed", Cause.squash(cause))),
      ),
      TelemetrySpans.interaction,
      {
        kind: "consumer",
        attributes: {
          "messaging.system": "slack",
          "arona.interaction.type": "block_action",
        },
      },
    );
  }

  start(...args: Parameters<App["start"]>): Effect.Effect<void, SlackClientError> {
    return withSpan(
      Effect.tryPromise({
        try: () => this.#app.start(...args),
        catch: (cause) =>
          new SlackClientError({
            operation: "start",
            message: "Slack app failed to start",
            cause,
          }),
      }).pipe(Effect.asVoid),
      TelemetrySpans.clientStart,
      { attributes: { "messaging.system": "slack" } },
    );
  }

  destroy(): Effect.Effect<void, SlackClientError> {
    return Effect.gen({ self: this }, function* () {
      yield* Effect.forEach(
        [...this.#interactionRoots.values()],
        (root) => root.close,
        { discard: true, concurrency: "unbounded" },
      );
      this.#interactionRoots.clear();
      yield* Effect.tryPromise({
        try: () => this.#app.stop(),
        catch: (cause) =>
          new SlackClientError({
            operation: "stop",
            message: "Slack app failed to stop",
            cause,
          }),
      }).pipe(Effect.asVoid);
    });
  }

  addRoot(root: SlackMessageRootLike): this {
    this.#interactionRoots.set(root.uuid, root);
    return this;
  }

  removeInteractionListener(uuid: string): this {
    this.#interactionRoots.delete(uuid);
    return this;
  }

  /** Alias kept for symmetry with the original Slack client API. */
  removeRoot(uuid: string): this {
    return this.removeInteractionListener(uuid);
  }
}
