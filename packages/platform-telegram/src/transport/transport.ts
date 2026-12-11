import { Context, Duration, Effect, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import { makeTelegramBotApi, TelegramTimeout, type TelegramBotApiOptions } from "./bot-api";
import type { TelegramTransportShape } from "./types";

/**
 * Telegram transport capabilities.
 *
 * The table lives next to the transport, so `@arona/core` never needs to know
 * Telegram's modes or features.
 */
export interface TelegramCapabilities {
  readonly sendMessage: boolean;
  readonly editMessage: boolean;
  readonly inlineKeyboards: boolean;
  readonly callbackQueries: boolean;
  readonly typing: boolean;
  readonly messageThreads: boolean;
  readonly ephemeralMessages: boolean;
  readonly files: boolean;
  readonly modals: boolean;
  readonly commandRegistration: boolean;
}

/**
 * What the webhook transport supports.
 *
 * Telegram has no threads (only replies) and no ephemeral messages; a bot
 * cannot edit a user's message either. Those gaps stay visible so an adapter
 * never promises a surface Arona cannot render.
 */
export const telegramCapabilities = {
  webhook: {
    sendMessage: true,
    editMessage: true,
    inlineKeyboards: true,
    callbackQueries: true,
    typing: true,
    messageThreads: false,
    ephemeralMessages: false,
    files: false,
    modals: false,
    commandRegistration: false,
  },
} as const satisfies Record<"webhook", TelegramCapabilities>;

export type TelegramWebhookCapabilities = (typeof telegramCapabilities)["webhook"];

/**
 * The Telegram transport as an Effect service.
 *
 * `TelegramTransportShape` is the interface Arona's host and message target
 * depend on; this service is how it reaches them. The Bot API layer needs only
 * an `HttpClient`, so building it never requires a live token.
 */
export class TelegramTransport extends Context.Service<TelegramTransport, TelegramTransportShape>()(
  "@arona/platform-telegram/transport/TelegramTransport",
) {
  /** Wraps an existing transport, such as a fake or a queue. */
  static readonly layerFrom = (transport: TelegramTransportShape): Layer.Layer<TelegramTransport> =>
    Layer.succeed(TelegramTransport, transport);

  /** Builds the Bot API transport from an injected HTTP client. */
  static readonly layerBotApi = (
    options: TelegramBotApiOptions,
  ): Layer.Layer<TelegramTransport, never, HttpClient.HttpClient> =>
    Layer.effect(
      TelegramTransport,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;
        const timeout =
          options.timeout === undefined
            ? yield* TelegramTimeout
            : Duration.fromInputUnsafe(options.timeout);
        return makeTelegramBotApi({ ...options, timeout, http });
      }),
    );

  /** Alias of `layerBotApi`: the Bot API is the transport Arona ships. */
  static readonly layer = TelegramTransport.layerBotApi;
}
