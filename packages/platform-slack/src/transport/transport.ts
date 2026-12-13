import {
  PushTransport,
  Reliability,
  RequestTransport,
  type PushTransportShape,
  type RequestTransportShape,
} from "@arona/core";
import { Context, Effect, Layer, type Stream } from "effect";
import type * as Mac from "effect/crypto/Mac";
import type * as HttpClient from "effect/http/HttpClient";
import * as MacModule from "effect/crypto/Mac";
import type * as Socket from "effect/socket/Socket";
import { SlackError } from "./errors";
import {
  createSlackHttpHandler,
  type SlackHttpHandler,
  type SlackHttpHandlerOptions,
  type SlackHttpRequest,
  type SlackHttpResponse,
} from "./http";
import { SocketModeClient } from "./socket-mode";
import type { SlackInteractionPayload, SlackEvent, SlackMessageEvent } from "./types";
import { SlackWebApi, type SlackWebApiShape } from "./web-api";
import type { Redacted } from "effect";
import type { Duration } from "effect";

/**
 * Slack transport capabilities.
 *
 * The literal table lives here, next to the transports that implement it, so
 * `@arona/core` never needs to know Slack's modes or features.
 */
export interface SlackTransportCapabilities {
  readonly pushEvents: boolean;
  readonly pushInteractions: boolean;
  readonly requestInteractions: boolean;
  readonly sendMessage: boolean;
  readonly editMessage: boolean;
  readonly ephemeralMessages: boolean;
  readonly files: boolean;
  readonly modals: boolean;
  readonly commandRegistration: boolean;
}

export const slackTransportCapabilities = {
  socket: {
    pushEvents: true,
    pushInteractions: true,
    requestInteractions: false,
    sendMessage: true,
    editMessage: true,
    ephemeralMessages: false,
    files: false,
    modals: true,
    commandRegistration: false,
  },
  http: {
    pushEvents: false,
    pushInteractions: false,
    requestInteractions: true,
    sendMessage: true,
    editMessage: true,
    ephemeralMessages: false,
    files: false,
    modals: true,
    commandRegistration: false,
  },
} as const satisfies Record<"socket" | "http", SlackTransportCapabilities>;

export type SlackSocketCapabilities = (typeof slackTransportCapabilities)["socket"];
export type SlackHttpCapabilities = (typeof slackTransportCapabilities)["http"];

/** Settings for the Socket Mode transport. */
export interface SlackSocketTransportOptions {
  /** Bot token (`xoxb-`). */
  readonly token: Redacted.Redacted<string>;
  /** App-level token (`xapp-`) with `connections:write`. */
  readonly appToken: Redacted.Redacted<string>;
  readonly baseUrl?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
  readonly readyTimeout?: Duration.Input | undefined;
  readonly maxReconnectAttempts?: number | undefined;
  /** Interactions buffered for a subscriber before the socket reader waits. Defaults to 256. */
  readonly interactionCapacity?: number | undefined;
  /** Rate-limit-aware retry budget for Web API calls. */
  readonly retry?: Reliability.RetryPolicy | undefined;
}

/** Settings for the HTTP Events API + Interactivity transport. */
export interface SlackHttpTransportOptions extends Omit<SlackHttpHandlerOptions, "signingSecret"> {
  /** Bot token (`xoxb-`). */
  readonly token: Redacted.Redacted<string>;
  readonly signingSecret: Redacted.Redacted<string>;
  readonly baseUrl?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
  /** Rate-limit-aware retry budget for Web API calls. */
  readonly retry?: Reliability.RetryPolicy | undefined;
}

/** A Socket Mode transport with push events and interactions. */
export interface SlackSocketTransport extends PushTransportShape<
  "socket",
  SlackSocketCapabilities,
  SlackEvent,
  SlackError
> {
  readonly api: SlackWebApiShape;
  readonly messages: Stream.Stream<SlackMessageEvent>;
  readonly interactions: Stream.Stream<SlackInteractionPayload>;
}

/**
 * An HTTP transport.
 *
 * Slack POSTs Events API and Interactivity requests to `handler`. There is no
 * long-lived connection, so this variant deliberately has no event streams or
 * `start`.
 */
export interface SlackHttpTransport extends RequestTransportShape<
  "http",
  SlackHttpCapabilities,
  SlackHttpRequest,
  SlackHttpResponse,
  SlackError
> {
  readonly api: SlackWebApiShape;
  /**
   * The receiver accepts callbacks per request, so an adapter can route
   * interactions without the transport knowing about it at construction.
   */
  readonly handler: SlackHttpHandler;
}

export type SlackTransportShape = SlackSocketTransport | SlackHttpTransport;

/**
 * A Slack transport as an Effect service.
 *
 * Both variants share the Web API and lifecycle; only the inbound side differs.
 * Narrow on `mode` before using `events`, `messages`, `interactions` or `start`.
 */
export class SlackTransport extends Context.Service<SlackTransport, SlackTransportShape>()(
  "@arona/platform-slack/transport/SlackTransport",
) {
  /** Builds Socket Mode plus the bot-token Web API. */
  static readonly layerSocketMode = (
    options: SlackSocketTransportOptions,
  ): Layer.Layer<
    SlackTransport | PushTransport<SlackSocketTransport>,
    never,
    HttpClient.HttpClient | Socket.WebSocketConstructor
  > =>
    Layer.effectContext(
      Effect.gen(function* () {
        const api = yield* SlackWebApi;
        const socket = yield* SocketModeClient;
        const transport: SlackSocketTransport = {
          mode: "socket",
          capabilities: slackTransportCapabilities.socket,
          api,
          events: socket.events,
          messages: socket.messages,
          interactions: socket.interactions,
          start: socket.start,
          stop: socket.stop,
        };
        return Context.add(
          Context.make(SlackTransport, SlackTransport.of(transport)),
          PushTransport<SlackSocketTransport>("slack.socket"),
          transport,
        );
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          SlackWebApi.layer({
            token: options.token,
            ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
            ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
            ...(options.retry === undefined ? {} : { retry: options.retry }),
          }),
          SocketModeClient.layer({
            appToken: options.appToken,
            ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
            ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
            ...(options.readyTimeout === undefined ? {} : { readyTimeout: options.readyTimeout }),
            ...(options.maxReconnectAttempts === undefined
              ? {}
              : { maxReconnectAttempts: options.maxReconnectAttempts }),
            ...(options.interactionCapacity === undefined
              ? {}
              : { interactionCapacity: options.interactionCapacity }),
          }),
        ),
      ),
    );

  /** Builds the HTTP handler plus the bot-token Web API. */
  static readonly layerHttp = (
    options: SlackHttpTransportOptions,
  ): Layer.Layer<
    SlackTransport | RequestTransport<SlackHttpTransport>,
    never,
    HttpClient.HttpClient | Mac.Mac
  > =>
    Layer.effectContext(
      Effect.gen(function* () {
        const api = yield* SlackWebApi;
        const mac = yield* MacModule.Mac;
        const handler = createSlackHttpHandler({
          signingSecret: options.signingSecret,
          ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
          ...(options.onInteraction === undefined ? {} : { onInteraction: options.onInteraction }),
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
        });
        const transport: SlackHttpTransport = {
          mode: "http",
          capabilities: slackTransportCapabilities.http,
          api,
          handler: (request, handlers) =>
            handler(request, handlers).pipe(Effect.provideService(MacModule.Mac, mac)),
          stop: Effect.void,
        };
        return Context.add(
          Context.make(SlackTransport, SlackTransport.of(transport)),
          RequestTransport<SlackHttpTransport>("slack.http"),
          transport,
        );
      }),
    ).pipe(
      Layer.provide(
        SlackWebApi.layer({
          token: options.token,
          ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
          ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
          ...(options.retry === undefined ? {} : { retry: options.retry }),
        }),
      ),
    );
}
