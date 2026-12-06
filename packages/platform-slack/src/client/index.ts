import {
  Reliability,
  TelemetryMetrics,
  TelemetrySpans,
  count,
  makeEventBus,
  withSpan,
} from "@arona/core";
import { App, type AppOptions } from "@slack/bolt";
import type { ChatPostMessageResponse, ChatUpdateResponse } from "@slack/web-api";
import { MessageRootClient, type MessageRootClientShape } from "@arona/core";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  Predicate,
  Redacted,
  Ref,
  Stream,
} from "effect";
import { SlackClientError } from "./error";
import type {
  SlackActionPayload,
  SlackMessageEvent,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackWebClientShape,
} from "../types";

export { SlackClientError } from "./error";

/** A lifecycle failure inside the Bolt app, with a stable code and repair hint. */
const clientError = (operation: string, message: string, cause: unknown): SlackClientError =>
  new SlackClientError({
    operation,
    message,
    cause,
    code: "slack/client",
    repair: "Check the bot token and scopes, then retry the Slack call.",
  });

/**
 * How long one Slack Web API call may wait before it fails.
 *
 * The default is a conservative guess until a production latency baseline
 * exists. Override it through `AronaSlackClient.layer({ timeout })` or by
 * providing this reference.
 */
export const SlackClientTimeout = Context.Reference<Duration.Duration>(
  "@arona/platform-slack/client/SlackClientTimeout",
  { defaultValue: () => Duration.seconds(30) },
);

/** Bound root teardown so shutdown does not open one request per message. */
const CLOSE_CONCURRENCY = 8;

/** The root capabilities the client needs to route interactions. */
export interface SlackMessageRootLike {
  readonly uuid: string;
  readonly host: {
    handles(actionId: string): boolean;
    interactionIds(): ReadonlyArray<string>;
    setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void;
  };
  interactionListener(payload: SlackActionPayload): Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

interface SlackTokens {
  readonly token: Redacted.Redacted<string>;
  readonly appToken: Redacted.Redacted<string>;
}

/** Bolt options whose tokens must be `Config.Redacted` values. */
export type AronaSlackClientOptions = Omit<AppOptions, keyof SlackTokens> &
  SlackTokens & {
    /** How long one Slack Web API call may wait. */
    readonly timeout?: Duration.Input | undefined;
    /**
     * Rate-limit-aware retry budget for Web API calls. `maxAttempts: 1`
     * disables retries. Posting a new message only retries rate limits, since a
     * timeout could already have delivered it; updates retry transient errors.
     */
    readonly retry?: Reliability.RetryPolicy | undefined;
  };

const resolveAppOptions = (options: AronaSlackClientOptions): AppOptions => {
  const { token, appToken, timeout: _timeout, retry: _retry, ...rest } = options;
  return {
    ...rest,
    token: Redacted.value(token),
    appToken: Redacted.value(appToken),
  };
};

const isSlackActionPayload = (value: unknown): value is SlackActionPayload =>
  Predicate.isObject(value) &&
  Predicate.isObject(value["action"]) &&
  Predicate.isString(value["action"]["action_id"]) &&
  typeof value["ack"] === "function";

export class SlackWebClient extends Context.Service<SlackWebClient, SlackWebClientShape>()(
  "@arona/platform-slack/client/SlackWebClient",
) {}

/** The Slack client surface consumed by applications and rendered messages. */
export interface AronaSlackClientShape {
  /** An Effect-native adapter over Bolt's Web API client. */
  readonly webClient: SlackWebClientShape;
  /** Incoming message events, one stream per subscriber. */
  readonly messages: Stream.Stream<SlackMessageEvent>;
  /** Routes a block action to the owning rendered message. */
  handleAction(payload: SlackActionPayload): Effect.Effect<void>;
  /** Starts the Bolt app. */
  readonly start: Effect.Effect<void, SlackClientError>;
  /** Closes rendered roots and stops the Bolt app. */
  readonly destroy: Effect.Effect<void, SlackClientError>;
  addRoot(root: SlackMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
}

/**
 * The Bolt WebClient calls the adapter wraps. Promises stop here: callers get
 * `SlackWebClientShape`, whose methods are Effects.
 */
export interface SlackWebClientCalls {
  readonly postMessage: (request: SlackPostMessageRequest) => Promise<ChatPostMessageResponse>;
  readonly update: (request: SlackUpdateRequest) => Promise<ChatUpdateResponse>;
}

export const makeWebClient = (
  calls: SlackWebClientCalls,
  timeout: Duration.Duration,
  retryPolicy: Reliability.RetryPolicy = Reliability.defaultRetryPolicy,
): SlackWebClientShape => {
  const call = <A>(
    operation: string,
    label: string,
    run: () => Promise<A>,
    isRetryable: (error: SlackClientError) => boolean,
  ): Effect.Effect<A, SlackClientError> =>
    Reliability.retryTransient(
      Effect.tryPromise({
        try: run,
        catch: (cause) => clientError(operation, `${label} failed`, cause),
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeout,
          orElse: () =>
            Effect.fail(
              new SlackClientError({
                operation,
                message: `${label} timed out after ${Duration.toMillis(timeout)}ms`,
                cause: new Error("Slack provider timeout"),
                code: "slack/timeout",
                repair:
                  "Increase SlackClientTimeout or check network reachability; the timeout stops the wait, not the remote call.",
              }),
            ),
        }),
      ),
      { policy: retryPolicy, isRetryable },
    );

  return {
    chat: {
      postMessage: (request: SlackPostMessageRequest) =>
        call(
          "chat.postMessage",
          "Slack chat.postMessage",
          () => calls.postMessage(request),
          Reliability.isRateLimitedError,
        ),
      update: (request: SlackUpdateRequest) =>
        call(
          "chat.update",
          "Slack chat.update",
          () => calls.update(request),
          Reliability.isRetryableError,
        ),
    },
  };
};

/**
 * A Slack app as an Effect service.
 *
 * It owns Arona rendered message roots and routes Block Kit actions to the
 * button handlers of the matching message. It provides `SlackWebClient` for
 * renders started from action handlers.
 */
export class AronaSlackClient extends Context.Service<AronaSlackClient, AronaSlackClientShape>()(
  "@arona/platform-slack/client/AronaSlackClient",
) {
  static readonly layer = (
    options: AronaSlackClientOptions,
  ): Layer.Layer<AronaSlackClient | SlackWebClient> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const timeout =
          options.timeout === undefined
            ? yield* SlackClientTimeout
            : Duration.fromInputUnsafe(options.timeout);

        const app = new App(resolveAppOptions(options));
        const started = yield* Ref.make(false);

        const stopApp = Effect.gen(function* () {
          const wasStarted = yield* Ref.getAndSet(started, false);
          if (!wasStarted) return;
          yield* Effect.tryPromise({
            try: () => app.stop(),
            catch: (cause) => clientError("stop", "Slack app failed to stop", cause),
          }).pipe(Effect.ignoreCause);
        });
        const interactionRoots = new Map<string, SlackMessageRootLike>();
        const byActionId = new Map<string, SlackMessageRootLike>();
        const idsByRoot = new Map<string, ReadonlyArray<string>>();

        const reindex = (root: SlackMessageRootLike, ids: ReadonlyArray<string>): void => {
          for (const id of idsByRoot.get(root.uuid) ?? []) {
            if (byActionId.get(id)?.uuid === root.uuid) byActionId.delete(id);
          }
          idsByRoot.set(root.uuid, ids);
          for (const id of ids) byActionId.set(id, root);
        };
        // Slack actions are handled before this bus; the stream only carries
        // message events, so coalescing under backpressure never drops an
        // interaction.
        const messages = yield* makeEventBus<SlackMessageEvent>({
          capacity: 1_024,
          isCritical: () => false,
        });
        const webClient = makeWebClient(
          {
            postMessage: (request) => app.client.chat.postMessage(request),
            update: (request) => app.client.chat.update(request),
          },
          timeout,
          options.retry,
        );

        let slackClient: AronaSlackClientShape;
        const rootClient: MessageRootClientShape = {
          addRoot: (root) => slackClient.addRoot(root as SlackMessageRootLike),
          removeInteractionListener: (uuid) => slackClient.removeInteractionListener(uuid),
        };
        const runtime = ManagedRuntime.make(
          Layer.mergeAll(
            Layer.succeed(SlackWebClient, webClient),
            Layer.succeed(MessageRootClient, rootClient),
          ),
        );
        yield* Effect.addFinalizer(() => runtime.disposeEffect);
        yield* Effect.addFinalizer(() => stopApp);
        const runBolt = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
          runtime.runPromise(effect);

        const handleAction: AronaSlackClientShape["handleAction"] = (payload) =>
          withSpan(
            Effect.gen(function* () {
              const actionId =
                "action_id" in payload.action && typeof payload.action.action_id === "string"
                  ? payload.action.action_id
                  : undefined;
              let handled = false;

              if (actionId !== undefined && actionId.length > 0) {
                const root = byActionId.get(actionId);
                if (root !== undefined) {
                  yield* root.interactionListener(payload);
                  handled = true;
                }
              }

              if (!handled) {
                yield* Effect.tryPromise({
                  try: () => payload.ack(),
                  catch: (cause) =>
                    clientError("ack", "Slack action acknowledgement failed", cause),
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
                const event =
                  (args as { event?: { type?: string }; body?: { type?: string } }).event?.type ??
                  (args as { body?: { type?: string } }).body?.type ??
                  "unknown";
                yield* Effect.tryPromise({
                  try: () => args.next(),
                  catch: (cause) => clientError("middleware", "Slack middleware failed", cause),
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

        app.message(/.*/, (args) => {
          const message = (args as { readonly message: SlackMessageEvent }).message;
          return runBolt(messages.publish(message));
        });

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
          webClient,
          messages: messages.events,
          handleAction,
          start: withSpan(
            Effect.gen(function* () {
              yield* Effect.tryPromise({
                try: () => app.start(),
                catch: (cause) => clientError("start", "Slack app failed to start", cause),
              });
              yield* Ref.set(started, true);
            }),
            TelemetrySpans.clientStart,
            { attributes: { "messaging.system": "slack" } },
          ),
          destroy: Effect.gen(function* () {
            yield* Effect.forEach([...interactionRoots.values()], (root) => root.close, {
              discard: true,
              concurrency: CLOSE_CONCURRENCY,
            });
            interactionRoots.clear();
            yield* stopApp;
            yield* runtime.disposeEffect;
          }),
          addRoot(root) {
            interactionRoots.set(root.uuid, root);
            root.host.setInteractionIndex((ids) => reindex(root, ids));
          },
          removeInteractionListener(uuid) {
            const root = interactionRoots.get(uuid);
            interactionRoots.delete(uuid);
            if (root === undefined) return;
            for (const id of idsByRoot.get(uuid) ?? []) {
              if (byActionId.get(id)?.uuid === uuid) byActionId.delete(id);
            }
            idsByRoot.delete(uuid);
          },
        };

        yield* Effect.addFinalizer(() =>
          Effect.forEach([...interactionRoots.values()], (root) => root.close, {
            discard: true,
            concurrency: CLOSE_CONCURRENCY,
          }),
        );

        slackClient = client;
        return Context.add(
          Context.add(
            Context.make(AronaSlackClient, AronaSlackClient.of(client)),
            SlackWebClient,
            webClient,
          ),
          MessageRootClient,
          rootClient,
        );
      }),
    );
}
