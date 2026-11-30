import { layer as discordConfigLayer } from "dfx/DiscordConfig";
import { DiscordGateway, DiscordLive } from "dfx/gateway";
import * as Discord from "dfx/types";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as Socket from "effect/socket/Socket";

export interface GatewayClientOptions {
  /** Bot token. Pass a `Config.Redacted` value directly. */
  readonly token: Redacted.Redacted<string>;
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

/** The Discord Gateway connection failed. */
export class GatewayError extends Schema.TaggedError<
  GatewayError,
  { readonly brand: unique symbol }
>()("GatewayError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export const gatewayError = (message: string, cause?: unknown): GatewayError =>
  new GatewayError({ message, cause: cause ?? new Error(message) });

const dispatchOf = (payload: Discord.GatewayReceivePayload): GatewayDispatch | undefined => {
  if (payload.op !== Discord.GatewayOpcodes.Dispatch) return undefined;
  return {
    t: payload.t,
    d: payload.d,
    ...(typeof payload.s === "number" ? { s: payload.s } : {}),
  };
};

const presenceOf = (presence: unknown): Discord.GatewayPresenceUpdateData | undefined => {
  if (presence === undefined) return undefined;
  return Schema.decodeUnknownSync(Schema.Struct({ status: Schema.String }))(
    presence,
  ) as Discord.GatewayPresenceUpdateData;
};

/** The single-process Discord Gateway facade. */
export interface GatewayServiceShape {
  /** Raw Gateway dispatch events, by Discord event name. */
  readonly events: Stream.Stream<GatewayDispatch>;
  /** Resolves on the first READY. */
  readonly ready: Effect.Effect<GatewayReady, GatewayError>;
  /** Sends an arbitrary Gateway payload on the current shard set. */
  readonly send: (payload: Discord.GatewaySendPayload) => Effect.Effect<void, GatewayError>;
}

/**
 * A single-process Discord Gateway client backed by dfx.
 *
 * dfx owns identify, heartbeat, resume, reconnect, shard lifecycle and the
 * dispatch stream. Arona exposes the transport as a scoped Layer.
 */
export class GatewayService extends Context.Service<GatewayService, GatewayServiceShape>()(
  "@arona/discord/GatewayService",
) {
  /** Provides a started Gateway client for the lifetime of the layer Scope. */
  static readonly layer = (
    options: GatewayClientOptions,
  ): Layer.Layer<GatewayService, never, Socket.WebSocketConstructor> =>
    Layer.effect(
      GatewayService,
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<GatewayDispatch>();
        const ready = yield* Deferred.make<GatewayReady, GatewayError>();
        const gatewayRef = yield* Ref.make<GatewayConnection | undefined>(undefined);
        const readyTimeout = options.readyTimeout ?? Duration.seconds(30);

        const presence = presenceOf(options.presence);
        const config = discordConfigLayer({
          token: options.token,
          ...(options.apiBase === undefined ? {} : { rest: { baseUrl: options.apiBase } }),
          gateway: {
            intents: options.intents,
            ...(presence === undefined ? {} : { presence }),
            shardCount: options.shardCount ?? 1,
          },
        });

        const run = Effect.scoped(
          Effect.gen(function* () {
            const gateway = yield* DiscordGateway;
            yield* Ref.set(gatewayRef, gateway);
            yield* gateway.dispatch.pipe(
              Stream.runForEach((payload) =>
                Effect.suspend(() => {
                  const dispatch = dispatchOf(payload);
                  if (dispatch === undefined) return Effect.void;
                  if (dispatch.t === "READY") {
                    const readyDispatch = dispatch.d as GatewayReady;
                    return Effect.andThen(
                      Deferred.succeed(ready, readyDispatch),
                      PubSub.publish(events, dispatch),
                    );
                  }
                  return PubSub.publish(events, dispatch);
                }),
              ),
              Effect.forkScoped,
            );
            return yield* Effect.never;
          }),
        ).pipe(
          Effect.provide(
            DiscordLive.pipe(Layer.provide(config), Layer.provide(FetchHttpClient.layer)),
          ),
        );

        yield* Effect.forkScoped(run);

        return GatewayService.of({
          events: Stream.fromPubSub(events),
          ready: Effect.timeoutOrElse(Deferred.await(ready), {
            duration: readyTimeout,
            orElse: () => Effect.fail(gatewayError("Gateway did not become ready")),
          }),
          send: (payload) =>
            Effect.flatMap(Ref.get(gatewayRef), (gateway) =>
              gateway === undefined
                ? Effect.fail(gatewayError("Gateway is not connected"))
                : gateway.send(payload).pipe(
                    Effect.asVoid,
                    Effect.mapError((cause) => gatewayError("Gateway send failed", cause)),
                  ),
            ),
        });
      }),
    );
}

/** Provides a started Gateway client for the lifetime of the layer scope. */
