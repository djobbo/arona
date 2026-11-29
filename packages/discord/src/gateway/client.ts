import { layer as discordConfigLayer } from "dfx/DiscordConfig";
import { DiscordGateway, DiscordLive } from "dfx/gateway";
import * as Discord from "dfx/types";
import { Context, Deferred, Duration, Effect, Layer, PubSub, Redacted, Ref, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as Socket from "effect/socket/Socket";

export interface GatewayClientOptions {
  readonly token: string;
  readonly intents: number;
  readonly presence?: unknown;
  /** Shard count to request. Defaults to one shard. */
  readonly shardCount?: number | undefined;
  /** Overrides Discord's REST base URL, useful for tests and proxies. */
  readonly apiBase?: string | undefined;
  /** How long to wait for READY before failing. Defaults to 30 seconds. */
  readonly readyTimeout?: Duration.Input | undefined;
}

type GatewayConnection = DiscordGateway;

/** A dispatch as Arona's event facade consumes it. */
export interface GatewayDispatch {
  readonly t: string;
  readonly d: unknown;
  readonly s?: number | null | undefined;
}

export type GatewayReady = Discord.GatewayReadyDispatchData;

export class GatewayError extends Error {
  readonly _tag = "GatewayError";

  constructor(message: string, options?: { readonly cause?: unknown | undefined }) {
    super(message, options);
  }
}

export const gatewayError = (message: string, cause?: unknown): GatewayError =>
  new GatewayError(message, cause === undefined ? undefined : { cause });

const dispatchOf = (payload: Discord.GatewayReceivePayload): GatewayDispatch | undefined => {
  if (payload.op !== Discord.GatewayOpcodes.Dispatch) return undefined;
  return {
    t: payload.t,
    d: payload.d,
    ...(typeof payload.s === "number" ? { s: payload.s } : {}),
  };
};

/**
 * A single-process Discord Gateway client backed by dfx.
 *
 * dfx owns identify, heartbeat, resume, reconnect, shard lifecycle and the
 * dispatch stream. Arona keeps a tiny facade because the public event API and
 * the message wrapper predate the migration.
 */
export class GatewayClient {
  readonly #events = Effect.runSync(PubSub.unbounded<GatewayDispatch>());
  readonly #ready = Deferred.makeUnsafe<GatewayReady, GatewayError>();
  readonly #gateway = Ref.makeUnsafe<GatewayConnection | undefined>(undefined);
  readonly #readyTimeout: Duration.Input;
  readonly run: Effect.Effect<never, GatewayError, Socket.WebSocketConstructor>;

  constructor(options: GatewayClientOptions) {
    this.#readyTimeout = options.readyTimeout ?? Duration.seconds(30);
    const config = discordConfigLayer({
      token: Redacted.make(options.token),
      ...(options.apiBase === undefined ? {} : { rest: { baseUrl: options.apiBase } }),
      gateway: {
        intents: options.intents,
        ...(options.presence === undefined
          ? {}
          : { presence: options.presence as Discord.GatewayPresenceUpdateData }),
        shardCount: options.shardCount ?? 1,
      },
    });

    this.run = Effect.scoped(
      Effect.gen({ self: this }, function* () {
        const gateway = yield* DiscordGateway;
        yield* Ref.set(this.#gateway, gateway);
        yield* gateway.dispatch.pipe(
          Stream.runForEach((payload) =>
            Effect.suspend(() => {
              const dispatch = dispatchOf(payload);
              if (dispatch === undefined) return Effect.void;
              if (dispatch.t === "READY") {
                const ready = dispatch.d as GatewayReady;
                return Effect.andThen(
                  Deferred.succeed(this.#ready, ready),
                  PubSub.publish(this.#events, dispatch),
                );
              }
              return PubSub.publish(this.#events, dispatch);
            }),
          ),
          Effect.forkScoped,
        );
        return yield* Effect.never;
      }),
    ).pipe(
      Effect.provide(DiscordLive.pipe(Layer.provide(config), Layer.provide(FetchHttpClient.layer))),
    );
  }

  /** Raw Gateway dispatch events, by Discord event name. */
  readonly events: Stream.Stream<GatewayDispatch> = Stream.fromPubSub(this.#events);

  /** Resolves on the first READY. */
  get ready(): Effect.Effect<GatewayReady, GatewayError> {
    return Effect.timeoutOrElse(Deferred.await(this.#ready), {
      duration: this.#readyTimeout,
      orElse: () => Effect.fail(gatewayError("Gateway did not become ready")),
    });
  }

  /** Sends an arbitrary Gateway payload on the current shard set. */
  send(payload: Discord.GatewaySendPayload): Effect.Effect<void, GatewayError> {
    return Effect.flatMap(Ref.get(this.#gateway), (gateway) =>
      gateway === undefined
        ? Effect.fail(gatewayError("Gateway is not connected"))
        : gateway.send(payload).pipe(
            Effect.asVoid,
            Effect.mapError((cause) => gatewayError("Gateway send failed", cause)),
          ),
    );
  }
}

/** The Gateway client as an Effect service. */
export class GatewayService extends Context.Service<
  GatewayService,
  { readonly client: GatewayClient }
>()("@arona/discord/GatewayService") {}

/** Creates a gateway client without starting it. */
export const make = (options: GatewayClientOptions): GatewayClient => new GatewayClient(options);

/** Provides a started Gateway client for the lifetime of the layer scope. */
export const gatewayLayer = (
  options: GatewayClientOptions,
): Layer.Layer<GatewayService, never, Socket.WebSocketConstructor> =>
  Layer.effect(
    GatewayService,
    Effect.gen(function* () {
      const client = new GatewayClient(options);
      yield* Effect.forkScoped(client.run);
      return { client };
    }),
  );
