import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "@arona/core";
import { App, type AppOptions } from "@slack/bolt";
import { Cause, Context, Effect, Layer, Schema } from "effect";
import { runBolt } from "./bolt-adapter";
import type {
  SlackActionPayload,
  SlackMessageEvent,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackWebClient,
} from "./types";

/** A Slack client operation failed. */
export class SlackClientError extends Schema.TaggedError<
  SlackClientError,
  { readonly brand: unique symbol }
>()("SlackClientError", {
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

/** The Slack client surface consumed by applications and rendered messages. */
export interface AronaSlackClientShape {
  /** The underlying Bolt app, for integrations that still need it. */
  readonly app: App;
  /** An Effect-native adapter over Bolt's Web API client. */
  readonly webClient: SlackWebClient;
  /** Registers an Effect-native message listener. */
  message(
    pattern: string | RegExp,
    handler: (args: { readonly message: SlackMessageEvent }) => Effect.Effect<void, unknown>,
  ): void;
  /** Routes a block action to the owning rendered message. */
  handleAction(payload: SlackActionPayload): Effect.Effect<void>;
  /** Starts the Bolt app. */
  readonly start: Effect.Effect<void, SlackClientError>;
  /** Closes rendered roots and stops the Bolt app. */
  readonly destroy: Effect.Effect<void, SlackClientError>;
  addRoot(root: SlackMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
  removeRoot(uuid: string): void;
}

const makeWebClient = (app: App): SlackWebClient => {
  const client = app.client;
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
};

/**
 * A Slack app as an Effect service.
 *
 * It owns Arona rendered message roots and routes Block Kit actions to the
 * button handlers of the matching message. It attaches itself to every
 * incoming message as `message.arona`, so rendering can find the Web API
 * client.
 */
export class AronaSlackClient extends Context.Service<
  AronaSlackClient,
  AronaSlackClientShape
>()("@arona/slack/AronaSlackClient") {
  static readonly layer = (
    options: AronaSlackClientOptions = {},
  ): Layer.Layer<AronaSlackClient> =>
    Layer.effect(
      AronaSlackClient,
      Effect.gen(function* () {
        const app = new App(options);
        const interactionRoots = new Map<string, SlackMessageRootLike>();
        const webClient = makeWebClient(app);

        const handleAction: AronaSlackClientShape["handleAction"] = (payload) =>
          withSpan(
            Effect.gen(function* () {
              const actionId =
                "action_id" in payload.action && typeof payload.action.action_id === "string"
                  ? payload.action.action_id
                  : undefined;
              let handled = false;

              if (actionId !== undefined && actionId.length > 0) {
                for (const root of interactionRoots.values()) {
                  if (!root.host.handles(actionId)) continue;
                  yield* root.interactionListener(payload);
                  handled = true;
                  break;
                }
              }

              if (!handled) {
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
              Effect.catchCause((cause) =>
                Effect.logError("Slack action failed", Cause.squash(cause)),
              ),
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

        app.use((args) =>
          runBolt(
            withSpan(
              Effect.gen(function* () {
                const message = (args as { message?: SlackMessageEvent }).message;
                if (message !== undefined) {
                  (
                    message as SlackMessageEvent & {
                      arona?: { readonly client: AronaSlackClientShape };
                    }
                  ).arona = { client };
                }

                const event =
                  (args as { event?: { type?: string }; body?: { type?: string } }).event?.type ??
                  (args as { body?: { type?: string } }).body?.type ??
                  "unknown";
                yield* Effect.tryPromise({
                  try: () => args.next(),
                  catch: (cause) =>
                    new SlackClientError({
                      operation: "middleware",
                      message: "Slack middleware failed",
                      cause,
                    }),
                });
                yield* Effect.annotateCurrentSpan({ "arona.slack.event": event });
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logError("Slack middleware failed", Cause.squash(cause)),
                ),
              ),
              TelemetrySpans.slackEvent,
              {
                kind: "consumer",
                attributes: { "messaging.system": "slack" },
              },
            ),
          ),
        );

        app.action(/.*/, (args) => {
          if (!isSlackActionPayload(args)) return Promise.resolve();
          return runBolt(handleAction(args));
        });

        app.error((error) => {
          const failure = Effect.gen(function* () {
            yield* count(TelemetryMetrics.operationErrors, 1, {
              "messaging.system": "slack",
              "arona.operation": "bolt",
              "error.type": error.name,
            });
            yield* Effect.logError("Slack Bolt error", error);
          });
          return runBolt(failure);
        });

        const client: AronaSlackClientShape = {
          app,
          webClient,
          message(pattern, handler) {
            app.message(pattern, (args) =>
              runBolt(handler(args as { readonly message: SlackMessageEvent })),
            );
          },
          handleAction,
          start: withSpan(
            Effect.tryPromise({
              try: () => app.start(),
              catch: (cause) =>
                new SlackClientError({
                  operation: "start",
                  message: "Slack app failed to start",
                  cause,
                }),
            }).pipe(Effect.asVoid),
            TelemetrySpans.clientStart,
            { attributes: { "messaging.system": "slack" } },
          ),
          destroy: Effect.gen(function* () {
            yield* Effect.forEach([...interactionRoots.values()], (root) => root.close, {
              discard: true,
              concurrency: "unbounded",
            });
            interactionRoots.clear();
            yield* Effect.tryPromise({
              try: () => app.stop(),
              catch: (cause) =>
                new SlackClientError({
                  operation: "stop",
                  message: "Slack app failed to stop",
                  cause,
                }),
            }).pipe(Effect.asVoid);
          }),
          addRoot(root) {
            interactionRoots.set(root.uuid, root);
          },
          removeInteractionListener(uuid) {
            interactionRoots.delete(uuid);
          },
          removeRoot(uuid) {
            interactionRoots.delete(uuid);
          },
        };

        yield* Effect.addFinalizer(() =>
          Effect.forEach([...interactionRoots.values()], (root) => root.close, {
            discard: true,
            concurrency: "unbounded",
          }),
        );

        return AronaSlackClient.of(client);
      }),
    );
}
