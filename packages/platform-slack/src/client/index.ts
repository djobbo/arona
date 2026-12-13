import {
  CodedErrorFields,
  MessageRootClient,
  PushTransport,
  Reliability,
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
  type SlackError,
  type SlackHttpCapabilities,
  type SlackHttpHandler,
  type SlackHttpTransport,
  type SlackHttpTransportOptions,
  type SlackInteractionPayload,
  type SlackMessageEvent,
  type SlackSocketCapabilities,
  type SlackSocketTransport,
  type SlackSocketTransportOptions,
  type SlackWebApiShape,
} from "../transport";
import { Cause, Context, Duration, Effect, Layer, Match, Ref, Schema, Stream } from "effect";
import type * as Mac from "effect/crypto/Mac";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Socket from "effect/socket/Socket";
import type { SlackCommandPayload } from "../transport";
import type { SlackWebClientShape } from "../types";
import type { ImplementedSlackCommand } from "../commands/slack-command";
import { SlackWebClient } from "./web-client";

/** A Slack client operation failed. */
export { SlackWebClient } from "./web-client";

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
  interactionListener(payload: SlackInteractionPayload): Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

/** Application options shared by every Slack client mode. */
export interface SlackClientOptions {
  /** The bot's user id, used to ignore the bot's own messages. */
  readonly botUserId?: string | undefined;
  /** The bot's bot id, used to ignore the bot's own messages. */
  readonly botId?: string | undefined;
  /** Slash commands this client routes. Build the manifest from the same list. */
  readonly commands?: ReadonlyArray<ImplementedSlackCommand> | undefined;
  /**
   * Deduplicates a redelivered interaction by Slack's `trigger_id`.
   *
   * Slack retries an interactivity request it did not see answered within three
   * seconds, so a slow handler can otherwise run twice. The first delivery's
   * result is reused for later or concurrent deliveries with the same trigger
   * id. Pass `false` only when the host deduplicates upstream.
   */
  readonly interactionDedupe?:
    | {
        /** Resident entries. Defaults to 1000. */
        readonly capacity?: number | undefined;
        /** How long a completed interaction is remembered. Defaults to 15 minutes. */
        readonly timeToLive?: Duration.Input | undefined;
      }
    | false
    | undefined;
}

/** Options for the Slack Socket Mode client. */
export interface AronaSlackClientOptions extends SlackSocketTransportOptions, SlackClientOptions {}

/** Options for the Slack HTTP client. */
export interface AronaSlackHttpClientOptions
  extends SlackHttpTransportOptions, SlackClientOptions {}

/** The Slack push client surface consumed by applications and rendered messages. */
export interface AronaSlackSocketClientShape extends PushAdapterClient<
  "socket",
  SlackSocketCapabilities,
  SlackMessageEvent,
  SlackInteractionPayload,
  SlackClientError
> {
  /** The full bot-token Web API. */
  readonly api: SlackWebApiShape;
  /** Incoming interactions, one stream per subscriber. */
  readonly interactions: Stream.Stream<SlackInteractionPayload>;
  addRoot(root: SlackMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
}

/** The Slack HTTP client surface. */
export interface AronaSlackHttpClientShape extends RequestAdapterClient<
  "http",
  SlackHttpCapabilities,
  SlackInteractionPayload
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
  views: {
    open: (request) => api.views.open(request),
  },
});

interface SelfIds {
  readonly userId: string | undefined;
  readonly botId: string | undefined;
}

interface SlackRootRouting {
  readonly addRoot: (root: SlackMessageRootLike) => void;
  readonly removeInteractionListener: (uuid: string) => void;
  readonly handleInteraction: (payload: SlackInteractionPayload) => Effect.Effect<void>;
  readonly closeRoots: Effect.Effect<void>;
}

type InteractionKind = "block_action" | "view_submission" | "view_closed" | "options" | "command";

const kindOf = (payload: SlackInteractionPayload): InteractionKind =>
  Match.value(payload).pipe(
    Match.tag("view_submission", () => "view_submission" as const),
    Match.tag("view_closed", () => "view_closed" as const),
    Match.tag("options", () => "options" as const),
    Match.tag("slash_command", () => "command" as const),
    Match.orElse(() => "block_action" as const),
  );

const actionIdOf = (payload: SlackInteractionPayload): string | undefined =>
  Match.value(payload).pipe(
    Match.tag("view_submission", (submission) => submission.payload.callback_id),
    Match.tag("view_closed", (closed) => closed.payload.callback_id),
    Match.tag("options", (options) => options.body.action_id),
    Match.tag("slash_command", () => undefined),
    Match.orElse((action) => action.action.action_id),
  );

const commandName = (command: string): string =>
  command.startsWith("/") ? command.slice(1) : command;

/**
 * Slack's retry identity for an interaction.
 *
 * Slack resends the same request when the first one misses the three-second
 * acknowledgement budget, including the same `trigger_id`; a new user action
 * gets a new id. View closes and external-select option requests carry no
 * retry id, so they are never deduplicated.
 */
const retryKeyOf = (payload: SlackInteractionPayload): string | undefined => {
  const triggerId = Match.value(payload).pipe(
    Match.tag("view_submission", (submission) => submission.body.trigger_id),
    Match.tag("slash_command", (command) => command.body.trigger_id),
    Match.tag("view_closed", () => undefined),
    Match.tag("options", () => undefined),
    Match.orElse((action) => action.body.trigger_id),
  );
  if (triggerId === undefined || triggerId.length === 0) return undefined;
  return `${kindOf(payload)}:${triggerId}`;
};

/**
 * The platform-neutral root index and interaction router.
 *
 * Both the push and request clients share it, so a future transport only has
 * to deliver a `SlackInteractionPayload`.
 */
const makeRootRouting = (
  webClient: SlackWebClientShape,
  commands: ReadonlyArray<ImplementedSlackCommand>,
  dedupe: Reliability.SingleFlight<string, void, never> | undefined,
): SlackRootRouting => {
  const interactionRoots = new Map<string, SlackMessageRootLike>();
  const byActionId = new Map<string, SlackMessageRootLike>();
  const idsByRoot = new Map<string, ReadonlyArray<string>>();
  const commandsByName = new Map(commands.map((command) => [command.name, command]));

  const reindex = (root: SlackMessageRootLike, ids: ReadonlyArray<string>): void => {
    // A removed root can still commit; its listener must not resurrect it.
    if (!interactionRoots.has(root.uuid)) return;
    for (const id of idsByRoot.get(root.uuid) ?? []) {
      if (byActionId.get(id)?.uuid === root.uuid) byActionId.delete(id);
    }
    idsByRoot.set(root.uuid, ids);
    for (const id of ids) byActionId.set(id, root);
  };

  const acknowledge = (payload: SlackInteractionPayload): Effect.Effect<void> =>
    payload.ack.pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Slack acknowledgement failed", Cause.squash(cause)),
      ),
    );

  const runCommand = (payload: SlackCommandPayload): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const command = commandsByName.get(commandName(payload.command));
      if (command === undefined) {
        yield* acknowledge(payload);
        return false;
      }
      yield* command
        .handle({ name: command.name, text: payload.text, payload })
        .pipe(Effect.provideService(SlackWebClient, webClient));
      return true;
    });

  const route = (payload: SlackInteractionPayload): Effect.Effect<void> =>
    withSpan(
      Effect.gen(function* () {
        const kind = kindOf(payload);
        const id = actionIdOf(payload);
        const root = id === undefined ? undefined : byActionId.get(id);
        let handled = root !== undefined;

        if (root !== undefined) {
          yield* root.interactionListener(payload);
        } else {
          handled = yield* Match.value(payload).pipe(
            Match.tag("slash_command", (command) => runCommand(command)),
            Match.orElse(() => acknowledge(payload).pipe(Effect.as(false))),
          );
        }

        yield* count(TelemetryMetrics.interactions, 1, {
          "messaging.system": "slack",
          "arona.interaction.type": kind,
          "arona.handled": handled,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Slack interaction failed", Cause.squash(cause)),
        ),
      ),
      TelemetrySpans.interaction,
      {
        kind: "consumer",
        attributes: {
          "messaging.system": "slack",
          "arona.interaction.type": kindOf(payload),
        },
      },
    );

  const handleInteraction = (payload: SlackInteractionPayload): Effect.Effect<void> => {
    if (dedupe === undefined) return route(payload);
    const key = retryKeyOf(payload);
    return key === undefined ? route(payload) : dedupe.run(key, route(payload));
  };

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
    const api = transport.api;
    const webClient = makeWebClient(api);
    const dedupe =
      options.interactionDedupe === false
        ? undefined
        : yield* Reliability.makeSingleFlight<string, void, never>({
            capacity: options.interactionDedupe?.capacity ?? 1_000,
            timeToLive: options.interactionDedupe?.timeToLive ?? Duration.minutes(15),
          });
    const routing = makeRootRouting(webClient, options.commands ?? [], dedupe);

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
      webClient,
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
 * It owns Arona rendered message roots and routes Block Kit actions, views and
 * commands to the matching handler. The transport is injected through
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
        const transport = yield* PushTransport<SlackSocketTransport>("slack.socket");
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
        const transport = yield* RequestTransport<SlackHttpTransport>("slack.http");
        const base = yield* makeBase(transport, options);
        const handler: SlackHttpHandler = (request, handlers) =>
          transport.handler(request, {
            ...handlers,
            onInteraction: (interaction) => base.routing.handleInteraction(interaction),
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
