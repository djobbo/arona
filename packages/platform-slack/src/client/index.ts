import {
  CodedErrorFields,
  MessageRootClient,
  PushTransport,
  RequestTransport,
  TelemetryMetrics,
  TelemetrySpans,
  count,
  withSpan,
  type MessageRootClientShape,
  type PushAdapterClient,
  type RequestAdapterClient,
} from "@arona/core";
import {
  SlackTimeout,
  SlackTransport,
  slackTransportCapabilities,
  type SlackActionBody,
  type SlackActionPayload,
  type SlackError,
  type SlackHttpCapabilities,
  type SlackHttpHandler,
  type SlackHttpTransport,
  type SlackHttpTransportOptions,
  type SlackMessageEvent,
  type SlackSocketCapabilities,
  type SlackSocketTransport,
  type SlackSocketTransportOptions,
  type SlackWebApiShape,
} from "@arona/transport-slack";
import { Cause, Context, Effect, Layer, Ref, Schema, Stream } from "effect";
import type * as Mac from "effect/crypto/Mac";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Socket from "effect/socket/Socket";
import type { SlackWebClientShape } from "../types";

/** A Slack client operation failed. */
export class SlackClientError extends Schema.TaggedError<
  SlackClientError,
  { readonly brand: unique symbol }
>()("SlackClientError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}

/** A lifecycle failure inside the Slack transport, with a stable code and repair hint. */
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
 * exists. Override it through `AronaSlackClient.layerSocketMode({ timeout })` or by
 * providing this reference.
 */
export const SlackClientTimeout = SlackTimeout;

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

/** Application options shared by every Slack client mode. */
export interface SlackClientOptions {
  /** The bot's user id, used to ignore the bot's own messages. */
  readonly botUserId?: string | undefined;
  /** The bot's bot id, used to ignore the bot's own messages. */
  readonly botId?: string | undefined;
}

/** Options for the Slack Socket Mode client. */
export interface AronaSlackClientOptions extends SlackSocketTransportOptions, SlackClientOptions {}

/** Options for the Slack HTTP client. */
export interface AronaSlackHttpClientOptions
  extends SlackHttpTransportOptions, SlackClientOptions {}

export class SlackWebClient extends Context.Service<SlackWebClient, SlackWebClientShape>()(
  "@arona/platform-slack/client/SlackWebClient",
) {}

/** The Slack push client surface consumed by applications and rendered messages. */
export interface AronaSlackSocketClientShape extends PushAdapterClient<
  "socket",
  SlackSocketCapabilities,
  SlackMessageEvent,
  SlackActionPayload,
  SlackClientError
> {
  /** The full bot-token Web API. */
  readonly api: SlackWebApiShape;
  /** Incoming block actions, one stream per subscriber. */
  readonly interactions: Stream.Stream<SlackActionPayload>;
  addRoot(root: SlackMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
}

/** The Slack HTTP client surface. */
export interface AronaSlackHttpClientShape extends RequestAdapterClient<
  "http",
  SlackHttpCapabilities,
  SlackActionPayload
> {
  /** The full bot-token Web API. */
  readonly api: SlackWebApiShape;
  /** Verifies and routes one Slack HTTP request. */
  readonly handler: SlackHttpHandler;
  addRoot(root: SlackMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
}

/** The shared facade consumed by applications, matching the Discord adapter. */
export type AronaClientShape = AronaSlackSocketClientShape | AronaSlackHttpClientShape;

/** The client service consumed by applications, whichever Slack mode is active. */
export class AronaClient extends Context.Service<AronaClient, AronaClientShape>()(
  "@arona/platform-slack/AronaClient",
) {}

const makeWebClient = (api: SlackWebApiShape): SlackWebClientShape => ({
  chat: {
    postMessage: (request) => api.chat.postMessage(request),
    update: (request) => api.chat.update(request),
  },
});

interface SelfIds {
  readonly userId: string | undefined;
  readonly botId: string | undefined;
}

interface SlackRootRouting {
  readonly addRoot: (root: SlackMessageRootLike) => void;
  readonly removeInteractionListener: (uuid: string) => void;
  readonly handleInteraction: (payload: SlackActionPayload) => Effect.Effect<void>;
  readonly closeRoots: Effect.Effect<void>;
}

/**
 * The platform-neutral root index and action router.
 *
 * Both the push and request clients share it, so a future transport only has
 * to deliver a `SlackActionPayload`.
 */
const makeRootRouting = (): SlackRootRouting => {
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

  const handleInteraction = (payload: SlackActionPayload): Effect.Effect<void> =>
    withSpan(
      Effect.gen(function* () {
        let handled = false;
        const actionId = payload.action.action_id;

        if (actionId.length > 0) {
          const root = byActionId.get(actionId);
          if (root !== undefined) {
            yield* root.interactionListener(payload);
            handled = true;
          }
        }

        if (!handled) {
          yield* payload.ack.pipe(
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

  const closeRoots: Effect.Effect<void> = Effect.suspend(() => {
    const roots = [...interactionRoots.values()];
    interactionRoots.clear();
    byActionId.clear();
    idsByRoot.clear();
    return Effect.forEach(roots, (root) => root.close, {
      discard: true,
      concurrency: CLOSE_CONCURRENCY,
    });
  });

  return {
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
    handleInteraction,
    closeRoots,
  };
};

interface SlackClientBase {
  readonly api: SlackWebApiShape;
  readonly webClient: SlackWebClientShape;
  readonly routing: SlackRootRouting;
  readonly selfIds: Ref.Ref<SelfIds>;
  readonly filterSelf: (
    stream: Stream.Stream<SlackMessageEvent>,
  ) => Stream.Stream<SlackMessageEvent>;
  readonly startTransport: (
    start: Effect.Effect<void, SlackError>,
  ) => Effect.Effect<void, SlackClientError>;
}

const makeBase = (
  transport: SlackSocketTransport | SlackHttpTransport,
  options: SlackClientOptions,
): Effect.Effect<SlackClientBase> =>
  Effect.gen(function* () {
    const selfIds = yield* Ref.make<SelfIds>({
      userId: options.botUserId,
      botId: options.botId,
    });
    const routing = makeRootRouting();
    const api = transport.api;

    const resolveSelf: Effect.Effect<void> = Effect.gen(function* () {
      const self = yield* Ref.get(selfIds);
      if (self.userId !== undefined || self.botId !== undefined) return;
      yield* api.call("auth.test", {}).pipe(
        Effect.tap((response) =>
          Ref.set(selfIds, {
            userId: typeof response["user_id"] === "string" ? response["user_id"] : undefined,
            botId: typeof response["bot_id"] === "string" ? response["bot_id"] : undefined,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Slack auth.test failed; self messages are not filtered",
            Cause.squash(cause),
          ),
        ),
      );
    });

    return {
      api,
      webClient: makeWebClient(api),
      routing,
      selfIds,
      filterSelf: (stream) =>
        stream.pipe(
          Stream.filterEffect((message) =>
            Ref.get(selfIds).pipe(
              Effect.map(
                (self) =>
                  (self.userId === undefined || message.user !== self.userId) &&
                  (self.botId === undefined || message.bot_id !== self.botId),
              ),
            ),
          ),
        ),
      startTransport: (start) =>
        withSpan(
          Effect.gen(function* () {
            yield* resolveSelf;
            yield* start;
          }).pipe(
            Effect.mapError((cause) => clientError("start", "Slack app failed to start", cause)),
          ),
          TelemetrySpans.clientStart,
          { attributes: { "messaging.system": "slack" } },
        ),
    };
  });

const makeRootClient = (client: AronaClientShape): MessageRootClientShape => ({
  addRoot: (root) => client.addRoot(root),
  removeInteractionListener: (uuid) => client.removeInteractionListener(uuid),
});

const socketContext = (
  client: AronaSlackSocketClientShape,
  webClient: SlackWebClientShape,
): Context.Context<AronaSlackClient | SlackWebClient | MessageRootClient | AronaClient> =>
  Context.add(
    Context.add(
      Context.add(
        Context.make(AronaSlackClient, AronaSlackClient.of(client)),
        SlackWebClient,
        webClient,
      ),
      MessageRootClient,
      makeRootClient(client),
    ),
    AronaClient,
    client,
  );

const httpContext = (
  client: AronaSlackHttpClientShape,
  webClient: SlackWebClientShape,
): Context.Context<AronaSlackHttpClient | SlackWebClient | MessageRootClient | AronaClient> =>
  Context.add(
    Context.add(
      Context.add(
        Context.make(AronaSlackHttpClient, AronaSlackHttpClient.of(client)),
        SlackWebClient,
        webClient,
      ),
      MessageRootClient,
      makeRootClient(client),
    ),
    AronaClient,
    client,
  );

const destroyWith = (routing: SlackRootRouting, stop: Effect.Effect<void>): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* routing.closeRoots;
    yield* stop;
  });

/**
 * A Slack app as an Effect service.
 *
 * It owns Arona rendered message roots and routes Block Kit actions to the
 * button handlers of the matching message. The transport is injected through
 * `SlackTransport`, so the host never chooses a runtime, a WebSocket
 * implementation or an HTTP client.
 */
export class AronaSlackClient extends Context.Service<
  AronaSlackClient,
  AronaSlackSocketClientShape
>()("@arona/platform-slack/client/AronaSlackClient") {
  /**
   * Builds the Socket Mode client from an injected `SlackTransport`.
   *
   * Use this to provide the transport yourself, for example from a custom
   * layer or a test double.
   */
  static readonly layerFromTransport = (options: SlackClientOptions = {}) =>
    Layer.effectContext(
      Effect.gen(function* () {
        const transport = yield* PushTransport<SlackSocketTransport>();
        const base = yield* makeBase(transport, options);
        const client: AronaSlackSocketClientShape = {
          mode: "socket",
          capabilities: slackTransportCapabilities.socket,
          api: base.api,
          messages: base.filterSelf(transport.messages),
          interactions: transport.interactions,
          handleInteraction: base.routing.handleInteraction,
          start: base.startTransport(transport.start),
          destroy: destroyWith(base.routing, transport.stop),
          addRoot: base.routing.addRoot,
          removeInteractionListener: base.routing.removeInteractionListener,
        };

        yield* Effect.forkScoped(
          transport.interactions.pipe(
            Stream.runForEach(base.routing.handleInteraction),
            Effect.catchCause((cause) => Effect.logError("Slack interaction stream failed", cause)),
          ),
        );
        yield* Effect.addFinalizer(() => client.destroy);

        return socketContext(client, base.webClient);
      }),
    );

  /** Builds Socket Mode on top of the platform transport. */
  static readonly layerSocketMode = (
    options: AronaSlackClientOptions,
  ): Layer.Layer<
    AronaSlackClient | SlackWebClient | MessageRootClient | AronaClient,
    never,
    HttpClient.HttpClient | Socket.WebSocketConstructor
  > =>
    AronaSlackClient.layerFromTransport(options).pipe(
      Layer.provide(SlackTransport.layerSocketMode(options)),
    );
}

/** The HTTP client service. */
export class AronaSlackHttpClient extends Context.Service<
  AronaSlackHttpClient,
  AronaSlackHttpClientShape
>()("@arona/platform-slack/client/AronaSlackHttpClient") {
  /**
   * Builds the HTTP client from an injected `SlackTransport`.
   *
   * The transport receiver is wrapped so every interaction flows through the
   * same root router as Socket Mode, without the transport knowing about it.
   */
  static readonly layerFromTransport = (options: SlackClientOptions = {}) =>
    Layer.effectContext(
      Effect.gen(function* () {
        const transport = yield* RequestTransport<SlackHttpTransport>();
        const base = yield* makeBase(transport, options);
        const handler: SlackHttpHandler = (request, handlers) =>
          transport.handler(request, {
            ...handlers,
            onInteraction: (body: SlackActionBody) => {
              const action = body.actions?.[0];
              if (action === undefined) return Effect.undefined;
              return base.routing.handleInteraction({
                action,
                body,
                payload: action,
                ack: Effect.void,
              });
            },
          });
        const client: AronaSlackHttpClientShape = {
          mode: "http",
          capabilities: slackTransportCapabilities.http,
          api: base.api,
          handler,
          handleInteraction: base.routing.handleInteraction,
          destroy: destroyWith(base.routing, transport.stop),
          addRoot: base.routing.addRoot,
          removeInteractionListener: base.routing.removeInteractionListener,
        };

        yield* Effect.addFinalizer(() => client.destroy);
        return httpContext(client, base.webClient);
      }),
    );

  /** Builds the HTTP client on top of the platform transport. */
  static readonly layerHttp = (
    options: AronaSlackHttpClientOptions,
  ): Layer.Layer<
    AronaSlackHttpClient | SlackWebClient | MessageRootClient | AronaClient,
    never,
    HttpClient.HttpClient | Mac.Mac
  > =>
    AronaSlackHttpClient.layerFromTransport(options).pipe(
      Layer.provide(SlackTransport.layerHttp(options)),
    );
}
