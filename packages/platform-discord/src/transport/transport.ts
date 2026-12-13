import { PushTransport, type BaseTransport, type PushTransportShape } from "@arona/core";
import { Context, Effect, Exit, Layer, Scope, type Duration } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Socket from "effect/socket/Socket";
import {
  GatewayService,
  type GatewayDispatch,
  type GatewayError,
  type GatewayReady,
} from "./gateway";
import { DiscordRest, type DiscordRestOptions, type DiscordRestShape } from "./rest";
import type * as Discord from "./types";

/**
 * Discord transport capabilities.
 *
 * The literal table lives here, next to the transports that implement it, so
 * `@arona/core` never needs to know Discord's modes or features.
 */
export interface DiscordTransportCapabilities {
  readonly pushEvents: boolean;
  readonly pushInteractions: boolean;
  readonly requestInteractions: boolean;
  readonly sendMessage: boolean;
  readonly editMessage: boolean;
  readonly ephemeralMessages: boolean;
  readonly files: boolean;
  readonly modals: boolean;
  readonly presence: boolean;
  readonly commandRegistration: boolean;
}

export const discordTransportCapabilities = {
  gateway: {
    pushEvents: true,
    pushInteractions: true,
    requestInteractions: false,
    sendMessage: true,
    editMessage: true,
    ephemeralMessages: true,
    files: true,
    modals: true,
    presence: true,
    commandRegistration: true,
  },
  http: {
    pushEvents: false,
    pushInteractions: false,
    requestInteractions: true,
    sendMessage: true,
    editMessage: true,
    ephemeralMessages: true,
    files: true,
    modals: true,
    presence: false,
    commandRegistration: true,
  },
} as const satisfies Record<"gateway" | "http", DiscordTransportCapabilities>;

export type DiscordGatewayCapabilities = (typeof discordTransportCapabilities)["gateway"];
export type DiscordHttpCapabilities = (typeof discordTransportCapabilities)["http"];

/** Gateway settings plus the REST settings every Discord transport needs. */
export interface DiscordGatewayTransportOptions extends DiscordRestOptions {
  readonly intents: number;
  readonly presence?: Discord.GatewayPresenceUpdateData | undefined;
  readonly shardCount?: number | undefined;
  readonly readyTimeout?: Duration.Input | undefined;
}

/** A long-lived Discord Gateway transport. */
export interface DiscordGatewayTransport extends PushTransportShape<
  "gateway",
  DiscordGatewayCapabilities,
  GatewayDispatch,
  GatewayError
> {
  /** The REST surface; the one API client both transports expose. */
  readonly api: DiscordRestShape;
  /** The first READY payload, including the bot user. */
  readonly ready: Effect.Effect<GatewayReady, GatewayError>;
}

/**
 * An HTTP interaction transport.
 *
 * Discord POSTs interactions to the application's endpoint. There is no
 * Gateway connection, so this variant deliberately has no `events` or `start`;
 * use the Worker interactions handler for inbound traffic.
 */
export interface DiscordHttpTransport extends BaseTransport<"http", DiscordHttpCapabilities> {
  /** The REST surface; the one API client both transports expose. */
  readonly api: DiscordRestShape;
}

export type DiscordTransportShape = DiscordGatewayTransport | DiscordHttpTransport;

/**
 * A Discord transport as an Effect service.
 *
 * Gateway and HTTP share REST and capabilities, but not the inbound side.
 * Narrow on `mode` before using `events` or `start`; that makes the
 * gateway-only features a compile-time error on the HTTP variant.
 */
export class DiscordTransport extends Context.Service<DiscordTransport, DiscordTransportShape>()(
  "@arona/platform-discord/transport/DiscordTransport",
) {
  private static readonly gatewayLayer = (
    options: DiscordGatewayTransportOptions,
  ): Layer.Layer<GatewayService, never, HttpClient.HttpClient | Socket.WebSocketConstructor> =>
    GatewayService.layer({
      token: options.token,
      intents: options.intents,
      ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
      ...(options.presence === undefined ? {} : { presence: options.presence }),
      ...(options.shardCount === undefined ? {} : { shardCount: options.shardCount }),
      ...(options.readyTimeout === undefined ? {} : { readyTimeout: options.readyTimeout }),
    });

  /** Builds a transport from caller-provided REST and Gateway layers. */
  static readonly layerGatewayFrom = <R>(
    restLayer: Layer.Layer<DiscordRest, never, R>,
    gatewayLayer: Layer.Layer<GatewayService, never, R>,
  ): Layer.Layer<DiscordTransport | PushTransport<DiscordGatewayTransport>, never, R> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        const gatewayScope = yield* Scope.make();
        const gatewayContext = yield* Layer.build(gatewayLayer).pipe(
          Effect.provideService(Scope.Scope, gatewayScope),
        );
        const gateway = Context.get(gatewayContext, GatewayService);
        const start = gateway.ready.pipe(Effect.asVoid);
        const stop: Effect.Effect<void> = Scope.close(gatewayScope, Exit.void);
        yield* Effect.addFinalizer(() => stop);
        const transport: DiscordGatewayTransport = {
          mode: "gateway",
          capabilities: discordTransportCapabilities.gateway,
          api: rest,
          events: gateway.events,
          start,
          ready: gateway.ready,
          stop,
        };
        return Context.add(
          Context.make(DiscordTransport, DiscordTransport.of(transport)),
          PushTransport<DiscordGatewayTransport>("discord.gateway"),
          transport,
        );
      }),
    ).pipe(Layer.provide(restLayer));

  /** Builds the REST client and a started Gateway connection. */
  static readonly layerGateway = (
    options: DiscordGatewayTransportOptions,
  ): Layer.Layer<
    DiscordTransport | PushTransport<DiscordGatewayTransport>,
    never,
    HttpClient.HttpClient | Socket.WebSocketConstructor
  > =>
    DiscordTransport.layerGatewayFrom(
      DiscordRest.layer(options),
      DiscordTransport.gatewayLayer(options),
    );

  /** Builds the REST client and an HTTP transport with no Gateway connection. */
  static readonly layerHttp = (
    options: DiscordRestOptions,
  ): Layer.Layer<DiscordTransport, never, HttpClient.HttpClient> =>
    Layer.effect(
      DiscordTransport,
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        return DiscordTransport.of({
          mode: "http",
          capabilities: discordTransportCapabilities.http,
          api: rest,
          stop: Effect.void,
        });
      }),
    ).pipe(Layer.provide(DiscordRest.layer(options)));

  /** Builds an HTTP transport around an existing REST layer. */
  static readonly layerHttpFrom = (
    restLayer: Layer.Layer<DiscordRest>,
  ): Layer.Layer<DiscordTransport> =>
    Layer.effect(
      DiscordTransport,
      Effect.gen(function* () {
        const rest = yield* DiscordRest;
        return DiscordTransport.of({
          mode: "http",
          capabilities: discordTransportCapabilities.http,
          api: rest,
          stop: Effect.void,
        });
      }),
    ).pipe(Layer.provide(restLayer));
}
