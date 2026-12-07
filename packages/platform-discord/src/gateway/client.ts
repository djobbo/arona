import {
  MessageRootClient,
  MessageSessionStore,
  PushTransport,
  TelemetrySpans,
  makeEventBus,
  withSpan,
  type MessageSessionStoreShape,
  type PushAdapterClient,
} from "@arona/core";
import { createEffectActor, createEffectLogic, send, waitFor } from "@xstate/effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";
import * as Discord from "@arona/transport-discord/types";
import {
  discordTransportCapabilities,
  type DiscordGatewayCapabilities,
  type DiscordGatewayTransport,
} from "@arona/transport-discord";
import {
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Redacted,
  Ref,
  Scope,
  Stream,
} from "effect";
import {
  commandSummaries,
  fetchGuildName,
  reloadCommands as reloadApplicationCommands,
} from "../commands/reload-commands";
import {
  BuildId,
  DiscordApplication,
  InteractionsClient,
  clientContext,
  type DiscordClientOptions,
  type DiscordClientShape,
  type DiscordSharedServices,
  makeDiscordClient,
} from "../client/core";
import {
  GatewayError,
  GatewayService,
  gatewayError,
  type GatewayDispatch,
} from "@arona/transport-discord";
import { AronaClient } from "../client/facade";
import { LoginOutcome, makeLoginMachine } from "./login";
import { GatewayMessage } from "./message";
import {
  intentsOf,
  type DiscordInteraction,
  type DiscordMessage,
  type DiscordUser,
} from "../model";
import { RestInteraction, isRawInteraction } from "../http";
import { DiscordRest, type DiscordRestShape } from "../rest";
import { nodeWire } from "../wire/node";

/** The typed events the gateway client publishes. */
export type DiscordGatewayEvent = Data.TaggedEnum<{
  Ready: { readonly user: DiscordUser };
  MessageCreate: { readonly message: DiscordMessage };
  InteractionCreate: { readonly interaction: DiscordInteraction };
  /** A gateway dispatch Arona does not model explicitly. */
  Dispatch: { readonly name: Discord.GatewayDispatchEvents; readonly data: unknown };
}>;

export const DiscordGatewayEvent = Data.taggedEnum<DiscordGatewayEvent>();

export interface DiscordGatewayClientOptions extends DiscordClientOptions {
  /** Bot token. Pass a `Config.Redacted` value directly. */
  readonly token: Redacted.Redacted<string>;
  /** Defaults to the `DiscordApplication` reference. */
  readonly clientId?: string | undefined;
  /** Defaults to the `DiscordApplication` reference; `None` registers globally. */
  readonly devGuildId?: Option.Option<string> | undefined;
  /** A bitfield or a list of intent bits. */
  readonly intents: number | ReadonlyArray<number>;
  /** Shard count to request from dfx. Defaults to one shard. */
  readonly shardCount?: number | undefined;
  readonly apiBase?: string | undefined;
  /** How long to wait for READY before failing the attempt. */
  readonly readyTimeout?: Duration.Input | undefined;
  /** How long one Discord REST call may wait. Uses the REST client default when omitted. */
  readonly restTimeout?: Duration.Input | undefined;
}

/**
 * Client options that do not own the transport.
 *
 * The token, intents and runtime services come from the injected
 * `PushTransport<DiscordGatewayTransport>`. Application identity still comes
 * from here or the `DiscordApplication` reference.
 */
export interface DiscordGatewayClientTransportOptions extends DiscordClientOptions {
  readonly clientId?: string | undefined;
  readonly devGuildId?: Option.Option<string> | undefined;
}

/** The gateway client surface consumed by applications and tests. */
export interface DiscordGatewayClientShape
  extends
    DiscordClientShape,
    PushAdapterClient<
      "gateway",
      DiscordGatewayCapabilities,
      DiscordMessage,
      DiscordInteraction,
      GatewayError
    > {
  readonly user: Option.Option<DiscordUser>;
  /** The REST surface; also the `api` field of the shared client facade. */
  readonly api: DiscordRestShape;
  /** Gateway events, one stream per subscriber. */
  readonly events: Stream.Stream<DiscordGatewayEvent>;
  /** Message-create events, one stream per subscriber. */
  readonly messages: Stream.Stream<DiscordMessage>;
  /** Interaction-create events, one stream per subscriber. */
  readonly interactions: Stream.Stream<DiscordInteraction>;
  /** Replaces the application's command list with the registered commands. */
  readonly reloadCommands: Effect.Effect<void, never>;
}

/** What the shared client needs from a concrete Gateway connection. */
interface GatewayRuntime {
  readonly rest: DiscordRestShape;
  /**
   * Connects and resolves with the bot user. The implementation subscribes to
   * its dispatch stream through `dispatch` exactly once per client scope.
   */
  readonly connect: (
    dispatch: (event: GatewayDispatch) => Effect.Effect<void>,
    scope: Scope.Closeable,
  ) => Effect.Effect<DiscordUser, GatewayError>;
  /** Releases the connection. Also runs when the layer scope closes. */
  readonly stop: Effect.Effect<void>;
}

interface GatewayClientContext {
  readonly client: DiscordGatewayClientShape;
  readonly context: Context.Context<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient
  >;
}

const makeClientContext = <R>(
  options: DiscordGatewayClientTransportOptions,
  sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  runtime: GatewayRuntime,
): Effect.Effect<GatewayClientContext, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const rest = runtime.rest;
    const resolvedSessions = yield* sessions;
    const build = options.build ?? (yield* BuildId);
    const core = makeDiscordClient({ ...options, build, wire: nodeWire }, resolvedSessions);
    const events = yield* makeEventBus<DiscordGatewayEvent>({
      isCritical: (event) =>
        DiscordGatewayEvent.$is("InteractionCreate")(event) ||
        DiscordGatewayEvent.$is("MessageCreate")(event),
    });
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    yield* Effect.addFinalizer(() => core.closeRoots);
    const clientId = options.clientId ?? (yield* DiscordApplication).clientId;
    if (clientId === undefined) {
      return yield* Effect.die(
        new Error("DiscordGatewayClient requires a clientId or DiscordApplication.clientId"),
      );
    }
    const devGuildId =
      options.devGuildId ?? (yield* DiscordApplication).devGuildId ?? Option.none();

    const publish = (event: DiscordGatewayEvent): Effect.Effect<void> => events.publish(event);

    const dispatch = (incoming: GatewayDispatch): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (incoming.t === Discord.GatewayDispatchEvents.Ready) return;
        if (incoming.t === Discord.GatewayDispatchEvents.InteractionCreate) {
          if (!isRawInteraction(incoming.d)) {
            yield* Effect.logWarning("Discord sent an interaction with an invalid payload");
            return;
          }
          const interaction: DiscordInteraction = new RestInteraction({
            raw: incoming.d,
            client: core,
            rest,
            mode: "gateway",
            respond: () => Effect.void,
          });
          yield* Effect.forkIn(scope)(
            core
              .handleInteraction(interaction)
              .pipe(
                Effect.catchCause((cause) => Effect.logError("Discord interaction failed", cause)),
              ),
          );
          yield* publish(DiscordGatewayEvent.InteractionCreate({ interaction }));
          return;
        }

        if (incoming.t === Discord.GatewayDispatchEvents.MessageCreate) {
          const message = new GatewayMessage({
            raw: incoming.d,
            client: core,
            rest,
          });
          yield* publish(DiscordGatewayEvent.MessageCreate({ message }));
          return;
        }

        yield* publish(DiscordGatewayEvent.Dispatch({ name: incoming.t, data: incoming.d }));
      });

    const startGateway: Effect.Effect<DiscordUser, GatewayError> = Effect.gen(function* () {
      const user = yield* withSpan(runtime.connect(dispatch, scope), TelemetrySpans.clientLogin, {
        attributes: {
          "messaging.system": "discord",
          "arona.client.id": clientId,
        },
      });
      yield* publish(DiscordGatewayEvent.Ready({ user }));
      return user;
    });

    const closeGateway: Effect.Effect<void> = runtime.stop;

    const reloadCommands: Effect.Effect<void, never> = Effect.gen(function* () {
      const summaries = commandSummaries(core.commands);
      const guildName = yield* fetchGuildName({
        devGuildId,
        rest,
      });
      yield* Effect.annotateCurrentSpan({
        "messaging.system": "discord",
        "arona.client.id": clientId,
        "arona.commands.count": core.commands.length,
        ...(summaries.length === 0 ? {} : { "arona.commands": summaries.join(", ") }),
        ...(Option.getOrUndefined(devGuildId) === undefined
          ? {}
          : { "arona.guild.id": Option.getOrUndefined(devGuildId) }),
        ...(guildName === undefined ? {} : { "arona.guild.name": guildName }),
      });
      yield* reloadApplicationCommands({
        clientId,
        devGuildId,
        ...(guildName === undefined ? {} : { guildName }),
        commands: core.commands,
      }).pipe(
        Effect.provideService(DiscordRest, rest),
        Effect.catchCause((cause) => Effect.logError("Discord command reload failed", cause)),
      );
    });

    const connect = createEffectLogic({
      effect: () =>
        startGateway.pipe(
          Effect.match({
            onFailure: (error) => LoginOutcome.Failed({ error }),
            onSuccess: (user) => LoginOutcome.Succeeded({ user }),
          }),
          Effect.tap((outcome) =>
            Match.value(outcome).pipe(
              Match.tag("Succeeded", () => reloadCommands),
              Match.tag("Failed", () => closeGateway),
              Match.exhaustive,
            ),
          ),
        ),
    });

    const loginActor = yield* createEffectActor(makeLoginMachine(connect)).pipe(
      Effect.provideService(Scope.Scope, scope),
    );

    const login: Effect.Effect<DiscordUser, GatewayError> = Effect.gen(function* () {
      const current = loginActor.getSnapshot();
      if (current.matches("destroyed")) {
        return yield* gatewayError("Gateway client has been destroyed");
      }
      if (current.matches("ready")) {
        const user = current.context.user;
        if (user === undefined) {
          return yield* Effect.die(new Error("Login is ready without a user"));
        }
        return user;
      }

      yield* send(loginActor, { type: "login" });
      const settled = yield* waitFor(
        loginActor,
        (snapshot) =>
          snapshot.matches("ready") || snapshot.matches("failed") || snapshot.matches("destroyed"),
      ).pipe(
        Effect.catchTag("ActorStoppedError", () =>
          gatewayError("Gateway client has been destroyed"),
        ),
      );

      if (settled.matches("ready")) {
        const user = settled.context.user;
        if (user === undefined) {
          return yield* Effect.die(new Error("Login is ready without a user"));
        }
        return user;
      }
      if (settled.matches("failed")) {
        const error = settled.context.error;
        if (error === undefined) {
          return yield* Effect.die(new Error("Login failed without an error"));
        }
        return yield* error;
      }
      return yield* gatewayError("Gateway client was destroyed while connecting");
    });

    const destroy: Effect.Effect<void> = Effect.gen(function* () {
      yield* send(loginActor, { type: "destroy" });
      yield* waitFor(loginActor, (snapshot) => snapshot.matches("destroyed")).pipe(
        Effect.catchTag("ActorStoppedError", () => Effect.void),
      );
      yield* closeGateway;
      yield* core.closeRoots;
      yield* Scope.close(scope, Exit.void);
    });

    const client: DiscordGatewayClientShape = {
      ...core,
      mode: "gateway",
      capabilities: discordTransportCapabilities.gateway,
      get user() {
        const snapshot = loginActor.getSnapshot();
        if (!snapshot.matches("ready")) return Option.none();
        const user = snapshot.context.user;
        return user === undefined ? Option.none() : Option.some(user);
      },
      api: rest,
      events: events.events,
      messages: events.events.pipe(
        Stream.filter(DiscordGatewayEvent.$is("MessageCreate")),
        Stream.map((event) => event.message),
      ),
      interactions: events.events.pipe(
        Stream.filter(DiscordGatewayEvent.$is("InteractionCreate")),
        Stream.map((event) => event.interaction),
      ),
      start: login.pipe(Effect.asVoid),
      reloadCommands,
      destroy,
    };

    return {
      client,
      context: Context.add(
        clientContext(client),
        DiscordGatewayClient,
        DiscordGatewayClient.of(client),
      ),
    };
  });

/**
 * The Node gateway client as an Effect service.
 *
 * Commands, sessions and interaction routing live in the core client; this
 * layer owns the Gateway transport, the REST client and the event stream.
 */
export class DiscordGatewayClient extends Context.Service<
  DiscordGatewayClient,
  DiscordGatewayClientShape
>()("@arona/platform-discord/gateway/DiscordGatewayClient") {
  private static readonly build = <R>(
    options: DiscordGatewayClientOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    R | HttpClient.HttpClient | Socket.WebSocketConstructor
  > =>
    Layer.effectContext(
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const http = yield* HttpClient.HttpClient;
        const constructor = yield* Socket.WebSocketConstructor;
        const gatewayScope = yield* Ref.make<Scope.Closeable | undefined>(undefined);
        const intents = intentsOf(options.intents);

        const stop: Effect.Effect<void> = Effect.gen(function* () {
          const current = yield* Ref.getAndSet(gatewayScope, undefined);
          if (current !== undefined) yield* Scope.close(current, Exit.void);
        });

        const connect = (
          dispatch: (event: GatewayDispatch) => Effect.Effect<void>,
        ): Effect.Effect<DiscordUser, GatewayError> =>
          Effect.gen(function* () {
            const attempt = yield* Scope.make();
            const previous = yield* Ref.getAndSet(gatewayScope, attempt);
            if (previous !== undefined) yield* Scope.close(previous, Exit.void);

            const context = yield* Layer.build(
              GatewayService.layer({
                token: options.token,
                intents,
                ...(options.shardCount === undefined ? {} : { shardCount: options.shardCount }),
                ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
                ...(options.readyTimeout === undefined
                  ? {}
                  : { readyTimeout: options.readyTimeout }),
              }),
            ).pipe(
              Effect.provideService(HttpClient.HttpClient, http),
              Effect.provideService(Socket.WebSocketConstructor, constructor),
              Effect.provideService(Scope.Scope, attempt),
            );
            const gateway = Context.get(context, GatewayService);

            yield* Effect.forkIn(attempt)(
              Stream.runForEach(gateway.events, (incoming) => dispatch(incoming)),
            );

            const readyDispatch = yield* gateway.ready;
            return readyDispatch.user;
          });

        return (yield* makeClientContext(options, sessions, { rest, connect, stop })).context;
      }),
    ).pipe(
      Layer.provide(
        DiscordRest.layer({
          token: options.token,
          ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
          ...(options.restTimeout === undefined ? {} : { timeout: options.restTimeout }),
        }),
      ),
    );

  private static readonly transportContext = <R>(
    options: DiscordGatewayClientTransportOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Effect.Effect<
    GatewayClientContext,
    never,
    PushTransport<DiscordGatewayTransport> | R | Scope.Scope
  > =>
    Effect.gen(function* () {
      const transport = yield* PushTransport<DiscordGatewayTransport>();
      const subscribed = yield* Ref.make(false);
      const connect = (
        dispatch: (event: GatewayDispatch) => Effect.Effect<void>,
        scope: Scope.Closeable,
      ): Effect.Effect<DiscordUser, GatewayError> =>
        Effect.gen(function* () {
          const already = yield* Ref.getAndSet(subscribed, true);
          if (!already) {
            yield* Effect.forkIn(scope)(Stream.runForEach(transport.events, dispatch));
          }
          yield* transport.start;
          const ready = yield* transport.ready;
          return ready.user;
        });

      return yield* makeClientContext(options, sessions, {
        rest: transport.api,
        connect,
        stop: transport.stop,
      });
    });

  private static readonly fromTransport = <R>(
    options: DiscordGatewayClientTransportOptions,
    sessions: Effect.Effect<MessageSessionStoreShape | undefined, never, R>,
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    PushTransport<DiscordGatewayTransport> | R
  > =>
    Layer.effectContext(
      Effect.map(
        DiscordGatewayClient.transportContext(options, sessions),
        (result) => result.context,
      ),
    );

  /**
   * A facade-only gateway layer for `Discord.layer`.
   *
   * It shares the exact builder with the concrete client layer, so the facade
   * cannot drift from the client it exposes.
   */
  static readonly sharedLayerFromTransport = (
    options: DiscordGatewayClientTransportOptions = {},
  ): Layer.Layer<
    DiscordSharedServices,
    never,
    PushTransport<DiscordGatewayTransport> | MessageSessionStore
  > =>
    Layer.effectContext(
      Effect.map(DiscordGatewayClient.transportContext(options, MessageSessionStore), (result) =>
        clientContext(result.client),
      ),
    );

  /**
   * Builds a gateway client from an injected `PushTransport`.
   *
   * The transport owns the token, intents, REST client and gateway connection.
   * The adapter only owns commands, sessions and interaction routing.
   */
  static readonly layerFromTransport = (
    options: DiscordGatewayClientTransportOptions = {},
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    PushTransport<DiscordGatewayTransport> | MessageSessionStore
  > => DiscordGatewayClient.fromTransport(options, MessageSessionStore);

  /** A transport-backed client without a session store. */
  static readonly layerFromTransportEphemeral = (
    options: DiscordGatewayClientTransportOptions = {},
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    PushTransport<DiscordGatewayTransport>
  > => DiscordGatewayClient.fromTransport(options, Effect.undefined);

  /**
   * A resumable client; provide a `MessageSessionStore`, an HTTP client and a
   * WebSocket constructor for the host runtime.
   */
  static readonly layer = (
    options: DiscordGatewayClientOptions,
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    HttpClient.HttpClient | MessageSessionStore | Socket.WebSocketConstructor
  > => DiscordGatewayClient.build(options, MessageSessionStore);

  /**
   * A client without a session store; messages cannot resume. The caller
   * chooses the HTTP and WebSocket runtime.
   */
  static readonly layerEphemeral = (
    options: DiscordGatewayClientOptions,
  ): Layer.Layer<
    DiscordGatewayClient | MessageRootClient | InteractionsClient | AronaClient,
    never,
    HttpClient.HttpClient | Socket.WebSocketConstructor
  > => DiscordGatewayClient.build(options, Effect.undefined);
}
