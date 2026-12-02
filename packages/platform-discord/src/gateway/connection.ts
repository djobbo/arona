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
  /** Validated dfx presence payload, forwarded to the identify call. */
  readonly presence?: Discord.GatewayPresenceUpdateData | undefined;
  /** Shard count to request. Defaults to one shard. */
  readonly shardCount?: number | undefined;
  /** Overrides Discord's REST base URL, useful for tests and proxies. */
  readonly apiBase?: string | undefined;
  /** How long to wait for READY before failing. Defaults to 30 seconds. */
  readonly readyTimeout?: Duration.Input | undefined;
}

type GatewayConnection = DiscordGateway;

/** A dispatch as Arona's event facade consumes it (dfx's typed union). */
export type GatewayDispatch = Discord.DistributedGatewayDispatchPayload;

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

const isDispatchPayload = (payload: Discord.GatewayReceivePayload): payload is GatewayDispatch =>
  payload.op === Discord.GatewayOpcodes.Dispatch;

/** The single-process Discord Gateway facade. */
export interface GatewayServiceShape {
  /** Typed Gateway dispatch events, exactly as dfx decoded them. */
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
  "@arona/platform-discord/GatewayService",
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
        yield* Effect.addFinalizer(() => PubSub.shutdown(events));

        const config = discordConfigLayer({
          token: options.token,
          ...(options.apiBase === undefined ? {} : { rest: { baseUrl: options.apiBase } }),
          gateway: {
            intents: options.intents,
            ...(options.presence === undefined ? {} : { presence: options.presence }),
            shardCount: options.shardCount ?? 1,
          },
        });

        const run = Effect.scoped(
          Effect.gen(function* () {
            const gateway = yield* DiscordGateway;
            yield* Ref.set(gatewayRef, gateway);
            yield* gateway.dispatch.pipe(
              Stream.filter(isDispatchPayload),
              Stream.runForEach((dispatch) =>
                Effect.gen(function* () {
                  if (dispatch.t === Discord.GatewayDispatchEvents.Ready) {
                    yield* Deferred.succeed(ready, dispatch.d);
                  }
                  yield* PubSub.publish(events, dispatch);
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
