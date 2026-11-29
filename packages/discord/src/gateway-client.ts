import { TelemetrySpans, withSpan } from "@arona/core";
import { NodeSocket } from "@effect/platform-node";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Option,
  Scope,
  Stream,
} from "effect";
import type * as Socket from "effect/socket/Socket";
import {
  commandSummaries,
  fetchGuildName,
  reloadCommands as reloadApplicationCommands,
} from "./commands/helpers/reload-commands";
import { DiscordClientCore, type DiscordClientCoreOptions } from "./core";
import { GatewayClient, type GatewayDispatch } from "./gateway/client";
import { GatewayMessage } from "./gateway/message";
import type { DiscordInteraction, DiscordMessage, DiscordUser } from "./model";
import { RestInteraction, type RawDiscordInteraction } from "./http";
import { DiscordRest } from "./rest";
import { nodeWire } from "./wire-node";

type Listener = (
  ...args: ReadonlyArray<unknown>
) => void | Effect.Effect<void, unknown>;

/** The typed events Arona emits. */
export interface DiscordGatewayClientEvents {
  readonly ready: readonly [DiscordUser];
  readonly messageCreate: readonly [DiscordMessage];
  readonly interactionCreate: readonly [DiscordInteraction];
}

export type { MessageRootLike as DiscordMessageRootLike } from "./core";

export interface DiscordGatewayClientOptions extends DiscordClientCoreOptions {
  readonly token: string;
  readonly clientId: string;
  readonly devGuildId?: string | undefined;
  /** A bitfield or a list of intent bits. */
  readonly intents: number | ReadonlyArray<number>;
  /** Shard count to request from dfx. Defaults to one shard. */
  readonly shardCount?: number | undefined;
  readonly apiBase?: string | undefined;
}

const intentsOf = (intents: number | ReadonlyArray<number>): number =>
  typeof intents === "number" ? intents : intents.reduce((mask, bit) => mask | bit, 0);

const eventNameOf = (dispatch: GatewayDispatch): string =>
  dispatch.t
    .toLowerCase()
    .replace(/_([a-z])/g, (_match, character: string) => character.toUpperCase());

/**
 * The Node gateway client.
 *
 * Commands, sessions and interaction routing live in `DiscordClientCore`; this
 * class only owns the Gateway transport, the REST client and the public
 * event facade.
 */
export class DiscordGatewayClient extends DiscordClientCore {
  readonly #token: string;
  readonly #clientId: string;
  readonly #devGuildId: string | undefined;
  readonly #apiBase: string | undefined;
  readonly #intents: number;
  readonly #shardCount: number | undefined;
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #scope = Scope.makeUnsafe();
  #rest: import("./rest").DiscordRestShape | undefined;
  #ready: Deferred.Deferred<DiscordUser, import("./gateway/client").GatewayError> | undefined;
  #user: DiscordUser | undefined;

  constructor(options: DiscordGatewayClientOptions) {
    super({ ...options, wire: options.wire ?? nodeWire });
    this.#token = options.token;
    this.#clientId = options.clientId;
    this.#devGuildId = options.devGuildId;
    this.#apiBase = options.apiBase;
    this.#intents = intentsOf(options.intents);
    this.#shardCount = options.shardCount;
  }

  get user(): DiscordUser | undefined {
    return this.#user;
  }

  /** Option-shaped counterpart of `user` for Effect-native callers. */
  get userOption(): Option.Option<DiscordUser> {
    return Option.fromNullishOr(this.#user);
  }

  get rest(): import("./rest").DiscordRestShape | undefined {
    return this.#rest;
  }

  /** Option-shaped counterpart of `rest` for Effect-native callers. */
  get restOption(): Option.Option<import("./rest").DiscordRestShape> {
    return Option.fromNullishOr(this.#rest);
  }

  on<K extends keyof DiscordGatewayClientEvents>(
    event: K,
    listener: (...args: DiscordGatewayClientEvents[K]) => void | Effect.Effect<void, unknown>,
  ): this;
  on(event: string, listener: Listener): this;
  on(event: string, listener: Listener): this {
    const listeners = this.#listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  once<K extends keyof DiscordGatewayClientEvents>(
    event: K,
    listener: (...args: DiscordGatewayClientEvents[K]) => void | Effect.Effect<void, unknown>,
  ): this;
  once(event: string, listener: Listener): this;
  once(event: string, listener: Listener): this {
    const wrapped: Listener = (...args) => {
      this.off(event, wrapped);
      listener(...args);
    };
    return this.on(event, wrapped);
  }

  off(event: string, listener: Listener): this {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  #emit(event: string, ...args: ReadonlyArray<unknown>): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const listeners = this.#listeners.get(event);
      if (listeners === undefined) return;
      yield* Effect.forEach(
        [...listeners],
        (listener) =>
          Effect.suspend(() => {
            try {
              const result = listener(...args);
              return Effect.isEffect(result)
                ? Effect.forkIn(this.#scope)(
                    result.pipe(
                      Effect.catchCause((cause) =>
                        Effect.logError("Discord event listener failed", Cause.squash(cause)),
                      ),
                    ),
                  ).pipe(Effect.asVoid)
                : Effect.void;
            } catch (cause) {
              return Effect.logError("Discord event listener threw", cause);
            }
          }),
        { discard: true },
      );
    });
  }

  /** Creates a client from an Effect program. */
  static make(options: DiscordGatewayClientOptions): Effect.Effect<DiscordGatewayClient> {
    return Effect.sync(() => new DiscordGatewayClient(options));
  }

  /**
   * Connects the Gateway and resolves with the bot user on READY.
   *
   * The returned Effect requires the REST service because gateway interactions
   * share the same message adapter as the HTTP profile.
   */
  login(): Effect.Effect<DiscordUser, import("./gateway/client").GatewayError, DiscordRest> {
    return Effect.gen({ self: this }, function* () {
      if (this.#user !== undefined) return this.#user;
      if (this.#ready !== undefined) return yield* Deferred.await(this.#ready);

      const ready = Deferred.makeUnsafe<
        DiscordUser,
        import("./gateway/client").GatewayError
      >();
      this.#ready = ready;
      yield* Effect.forkIn(this.#scope)(
        this.#startGateway(ready).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor)),
      );
      return yield* Deferred.await(ready);
    });
  }

  #startGateway(
    ready: Deferred.Deferred<DiscordUser, import("./gateway/client").GatewayError>,
  ): Effect.Effect<
    void,
    import("./gateway/client").GatewayError,
    DiscordRest | Socket.WebSocketConstructor
  > {
    return Effect.gen({ self: this }, function* () {
      const rest = yield* DiscordRest;
      this.#rest = rest;

      const gateway = new GatewayClient({
        token: this.#token,
        intents: this.#intents,
        ...(this.#shardCount === undefined ? {} : { shardCount: this.#shardCount }),
        ...(this.#apiBase === undefined ? {} : { apiBase: this.#apiBase }),
      });

      yield* Effect.forkIn(this.#scope)(gateway.run);
      yield* Effect.forkIn(this.#scope)(
        Stream.runForEach(gateway.events, (dispatch) => this.#dispatch(dispatch)),
      );

      const user = yield* withSpan(gateway.ready, TelemetrySpans.clientLogin, {
        attributes: {
          "messaging.system": "discord",
          "arona.client.id": this.#clientId,
        },
      });
      const loggedIn = user.user as DiscordUser;
      this.#user = loggedIn;
      yield* this.#emit("ready", loggedIn);
      yield* Deferred.succeed(ready, loggedIn);
    });
  }

  #dispatch(dispatch: GatewayDispatch): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const name = eventNameOf(dispatch);
      if (name === "ready") return;
      if (name === "interactionCreate") {
        const raw = dispatch.d as RawDiscordInteraction;
        const rest = this.#rest;
        if (rest === undefined) return;
        const interaction: DiscordInteraction = new RestInteraction({
          raw,
          client: this,
          rest,
          mode: "gateway",
          respond: () => undefined,
        });
        yield* Effect.forkIn(this.#scope)(
          this.handleInteraction(interaction).pipe(
            Effect.catchCause((cause) =>
              Effect.sync(() => console.error(Cause.squash(cause))),
            ),
          ),
        );
        yield* this.#emit(name, interaction);
        return;
      }

      if (name === "messageCreate" && this.#rest !== undefined) {
        const message = new GatewayMessage({
          raw: dispatch.d as never,
          client: this,
          rest: this.#rest,
        });
        yield* this.#emit(name, message);
        return;
      }

      yield* this.#emit(name, dispatch.d);
    });
  }

  reloadCommands(): Effect.Effect<void, never, DiscordRest> {
    return Effect.gen({ self: this }, function* () {
      const summaries = commandSummaries(this.commands);
      const guildName = yield* fetchGuildName({
        ...(this.#devGuildId === undefined ? {} : { devGuildId: this.#devGuildId }),
      });
      const attributes = {
        "messaging.system": "discord",
        "arona.client.id": this.#clientId,
        "arona.commands.count": this.commands.length,
        ...(summaries.length === 0 ? {} : { "arona.commands": summaries.join(", ") }),
        ...(this.#devGuildId === undefined ? {} : { "arona.guild.id": this.#devGuildId }),
        ...(guildName === undefined ? {} : { "arona.guild.name": guildName }),
      };

      yield* Effect.annotateCurrentSpan(attributes);
      yield* reloadApplicationCommands({
        clientId: this.#clientId,
        ...(this.#devGuildId === undefined ? {} : { devGuildId: this.#devGuildId }),
        ...(guildName === undefined ? {} : { guildName }),
        commands: this.commands,
      });
    });
  }

  destroy(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* Scope.close(this.#scope, Exit.void);
      this.#rest = undefined;
      this.#ready = undefined;
      this.#user = undefined;
      this.#listeners.clear();
    });
  }
}
