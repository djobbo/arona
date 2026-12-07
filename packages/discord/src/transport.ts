import type { PushTransport } from "@arona/core";
import {
  DiscordTransport,
  type DiscordGatewayTransport,
  type DiscordGatewayTransportOptions,
  type DiscordRestOptions,
} from "@arona/transport-discord";
import type { Layer } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import { intentsOf } from "./model";
import type * as Socket from "effect/socket/Socket";

/** A long-lived Gateway transport as a value. */
export interface GatewayTransport<R = never> {
  readonly mode: "gateway";
  readonly layer: Layer.Layer<DiscordTransport | PushTransport<DiscordGatewayTransport>, never, R>;
}

/** An HTTP interactions transport as a value. */
export interface HttpTransport<R = never> {
  readonly mode: "http";
  readonly layer: Layer.Layer<DiscordTransport, never, R>;
}

export type Transport<R = never> = GatewayTransport<R> | HttpTransport<R>;

/** Gateway transport options; intents accept a bitfield or a list. */
export interface GatewayTransportOptions extends Omit<DiscordGatewayTransportOptions, "intents"> {
  readonly intents: number | ReadonlyArray<number>;
}

/** Builds the Gateway transport; provide an HTTP client and WebSocket constructor. */
export const gateway = (
  options: GatewayTransportOptions,
): GatewayTransport<HttpClient.HttpClient | Socket.WebSocketConstructor> => ({
  mode: "gateway",
  layer: DiscordTransport.layerGateway({ ...options, intents: intentsOf(options.intents) }),
});

/** Builds the HTTP transport; provide an HTTP client. */
export const http = (options: DiscordRestOptions): HttpTransport<HttpClient.HttpClient> => ({
  mode: "http",
  layer: DiscordTransport.layerHttp(options),
});

/** Transport constructors shared by every Discord bot. */
export const transport = {
  gateway,
  http,
} as const;
