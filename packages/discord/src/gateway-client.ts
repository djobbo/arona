import { TelemetrySpans, withSpan } from "@arona/core";
import { NodeSocket } from "@effect/platform-node";
import {
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Redacted,
  Scope,
  Stream,
} from "effect";
import {
  commandSummaries,
  fetchGuildName,
  reloadCommands as reloadApplicationCommands,
} from "./commands/reload-commands";
import {
  type DiscordClientOptions,
  type DiscordClientShape,
  type MessageRootLike,
  makeDiscordClient,
} from "./core";
import { GatewayError, GatewayService, type GatewayDispatch } from "./gateway/client";
import { GatewayMessage } from "./gateway/message";
import type { DiscordInteraction, DiscordMessage, DiscordUser } from "./model";
import { RestInteraction, type RawDiscordInteraction } from "./http";
import { DiscordRest, type DiscordRestShape } from "./rest";
import { nodeWire } from "./wire-node";

/** The typed events the gateway client publishes. */
export type DiscordGatewayEvent = Data.TaggedEnum<{
  Ready: { readonly user: DiscordUser };
  MessageCreate: { readonly message: DiscordMessage };
  InteractionCreate: { readonly interaction: DiscordInteraction };
  /** A gateway dispatch Arona does not model explicitly. */
  Dispatch: { readonly name: string; readonly data: unknown };
}>;

export const DiscordGatewayEvent = Data.taggedEnum<DiscordGatewayEvent>();

export interface DiscordGatewayClientOptions extends DiscordClientOptions {
  /** Bot token. Pass a `Config.Redacted` value directly. */
  readonly token: Redacted.Redacted<string>;
  readonly clientId: string;
  /** Pass `Config.option(...)` directly; `None` registers commands globally. */
  readonly devGuildId: Option.Option<string>;
  /** A bitfield or a list of intent bits. */
  readonly intents: number | ReadonlyArray<number>;
  /** Shard count to request from dfx. Defaults to one shard. */
  readonly shardCount?: number | undefined;
  readonly apiBase?: string | undefined;
}

/** The gateway client surface consumed by applications and tests. */
export interface DiscordGatewayClientShape extends DiscordClientShape {
  readonly user: Option.Option<DiscordUser>;
  readonly rest: DiscordRestShape;
  /** Gateway events, one stream per subscriber. */
  readonly events: Stream.Stream<DiscordGatewayEvent>;
  /** Connects the Gateway and resolves with the bot user on READY. */
  readonly login: Effect.Effect<DiscordUser, GatewayError>;
  /** Replaces the application's command list with the registered commands. */
  readonly reloadCommands: Effect.Effect<void, never>;
  /** Closes the Gateway transport and all roots owned by this client. */
  readonly destroy: Effect.Effect<void>;
}

const intentsOf = (intents: number | ReadonlyArray<number>): number =>
  typeof intents === "number" ? intents : intents.reduce((mask, bit) => mask | bit, 0);

const eventNameOf = (dispatch: GatewayDispatch): string =>
  dispatch.t
    .toLowerCase()
    .replace(/_([a-z])/g, (_match, character: string) => character.toUpperCase());

/**
 * The Node gateway client as an Effect service.
 *
 * Commands, sessions and interaction routing live in the core client; this
 * layer owns the Gateway transport, the REST client and the event stream.
 */
export class DiscordGatewayClient extends Context.Service<
  DiscordGatewayClient,
  DiscordGatewayClientShape
>()("@arona/discord/DiscordGatewayClient") {
  static readonly layer = (
    options: DiscordGatewayClientOptions,
  ): Layer.Layer<DiscordGatewayClient> =>
    Layer.effect(
      DiscordGatewayClient,
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const core = makeDiscordClient({ ...options, wire: options.wire ?? nodeWire });
        const events = yield* PubSub.unbounded<DiscordGatewayEvent>();
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        yield* Effect.addFinalizer(() => PubSub.shutdown(events));
        const clientId = options.clientId;
        const devGuildId = Option.getOrUndefined(options.devGuildId);
        const intents = intentsOf(options.intents);
        let user: DiscordUser | undefined;
        let ready: Deferred.Deferred<DiscordUser, GatewayError> | undefined;

        const publish = (event: DiscordGatewayEvent): Effect.Effect<void> =>
          PubSub.publish(events, event).pipe(Effect.asVoid);

        const dispatch = (incoming: GatewayDispatch): Effect.Effect<void> =>
          Effect.gen(function* () {
            const name = eventNameOf(incoming);
            if (name === "ready") return;
            if (name === "interactionCreate") {
              const raw = incoming.d as RawDiscordInteraction;
              const interaction: DiscordInteraction = new RestInteraction({
                raw,
                client: core,
                rest,
                mode: "gateway",
                respond: () => undefined,
              });
              yield* Effect.forkIn(scope)(
                core
                  .handleInteraction(interaction)
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logError("Discord interaction failed", cause),
                    ),
                  ),
              );
              yield* publish(DiscordGatewayEvent.InteractionCreate({ interaction }));
              return;
            }

            if (name === "messageCreate") {
              const message = new GatewayMessage({
                raw: incoming.d as never,
                client: core,
                rest,
              });
              yield* publish(DiscordGatewayEvent.MessageCreate({ message }));
              return;
            }

            yield* publish(DiscordGatewayEvent.Dispatch({ name, data: incoming.d }));
          });

        const startGateway = (readyDeferred: Deferred.Deferred<DiscordUser, GatewayError>) =>
          Effect.gen(function* () {
            const context = yield* Layer.build(
              GatewayService.layer({
                token: options.token,
                intents,
                ...(options.shardCount === undefined ? {} : { shardCount: options.shardCount }),
                ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
              }),
            ).pipe(
              Effect.provide(NodeSocket.layerWebSocketConstructor),
              Effect.provideService(Scope.Scope, scope),
            );
            const gateway = Context.get(context, GatewayService);

            yield* Effect.forkIn(scope)(
              Stream.runForEach(gateway.events, (incoming) => dispatch(incoming)),
            );

            const readyDispatch = yield* withSpan(gateway.ready, TelemetrySpans.clientLogin, {
              attributes: {
                "messaging.system": "discord",
                "arona.client.id": clientId,
              },
            });
            const loggedIn = readyDispatch.user as DiscordUser;
            user = loggedIn;
            yield* publish(DiscordGatewayEvent.Ready({ user: loggedIn }));
            yield* Deferred.succeed(readyDeferred, loggedIn);
          });

        const login: Effect.Effect<DiscordUser, GatewayError> = Effect.gen(function* () {
          if (user !== undefined) return user;
          if (ready !== undefined) return yield* Deferred.await(ready);
          const deferred = yield* Deferred.make<DiscordUser, GatewayError>();
          ready = deferred;
          yield* Effect.forkIn(scope)(startGateway(deferred));
          return yield* Deferred.await(deferred);
        });

        const reloadCommands: Effect.Effect<void, never> = Effect.gen(function* () {
          const summaries = commandSummaries(core.commands);
          const guildName = yield* fetchGuildName({
            devGuildId: options.devGuildId,
          }).pipe(Effect.provideService(DiscordRest, rest));
          yield* Effect.annotateCurrentSpan({
            "messaging.system": "discord",
            "arona.client.id": clientId,
            "arona.commands.count": core.commands.length,
            ...(summaries.length === 0 ? {} : { "arona.commands": summaries.join(", ") }),
            ...(devGuildId === undefined ? {} : { "arona.guild.id": devGuildId }),
            ...(guildName === undefined ? {} : { "arona.guild.name": guildName }),
          });
          yield* reloadApplicationCommands({
            clientId,
            devGuildId: options.devGuildId,
            ...(guildName === undefined ? {} : { guildName }),
            commands: core.commands,
          }).pipe(Effect.provideService(DiscordRest, rest));
        });

        let destroyed = false;
        const destroy: Effect.Effect<void> = Effect.suspend(() => {
          if (destroyed) return Effect.void;
          destroyed = true;
          user = undefined;
          ready = undefined;
          return Effect.gen(function* () {
            yield* core.closeRoots;
            yield* Scope.close(scope, Exit.void);
          });
        });

        const client: DiscordGatewayClientShape = {
          ...core,
          get user() {
            return Option.fromNullishOr(user);
          },
          rest,
          events: Stream.fromPubSub(events),
          login,
          reloadCommands,
          destroy,
        };

        return DiscordGatewayClient.of(client);
      }),
    ).pipe(
      Layer.provide(DiscordRest.layer({ token: options.token })),
      Layer.provide(NodeSocket.layerWebSocketConstructor),
    );
}
