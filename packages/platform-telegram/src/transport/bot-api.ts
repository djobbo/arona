import { Context, Duration, Effect, Option, Redacted, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { telegramError, type TelegramError } from "./errors";
import {
  TelegramApiEnvelopeSchema,
  TelegramMessageResultSchema,
  answerCallbackBody,
  editMessageBody,
  sendChatActionBody,
  sendMessageBody,
} from "./schema";
import type {
  AnswerCallbackQueryRequest,
  EditMessageRequest,
  SendChatActionRequest,
  SendMessageRequest,
  TelegramMessageResult,
  TelegramTransportShape,
} from "./types";

/** How long one Bot API call may wait before it fails. */
export const TelegramTimeout = Context.Reference<Duration.Duration>(
  "@arona/platform-telegram/transport/TelegramTimeout",
  { defaultValue: () => Duration.seconds(30) },
);

export interface TelegramBotApiOptions {
  /** The bot token from BotFather. Never sent anywhere but the Bot API. */
  readonly token: Redacted.Redacted<string>;
  /** Defaults to `https://api.telegram.org`. */
  readonly baseUrl?: string | undefined;
  readonly timeout?: Duration.Input | undefined;
}

const invalidResponse = (method: string, cause: unknown): TelegramError =>
  telegramError(`telegram/${method}`, `Telegram ${method} returned an invalid response`, cause, {
    code: "telegram/invalid-response",
    repair: "Retry the call; if it persists, check the Bot API base URL.",
    retryable: true,
  });

const messageOf = (wire: typeof TelegramMessageResultSchema.Type): TelegramMessageResult => ({
  chatId: String(wire.chat.id),
  messageId: wire.message_id,
  text: wire.text ?? "",
});

/**
 * Builds the Bot API transport over an injected HTTP client.
 *
 * The token is only read when a call is made, so constructing this adapter
 * needs no live token and no network. Tests inject an `HttpClient` that answers
 * from memory.
 */
export const makeTelegramBotApi = (
  options: TelegramBotApiOptions & { readonly http: HttpClient.HttpClient },
): TelegramTransportShape => {
  const baseUrl = options.baseUrl ?? "https://api.telegram.org";
  const token = Redacted.value(options.token);
  const redactCause = (cause: unknown): Error => {
    // Telegram puts the token in the URL path, which Effect's default redaction
    // does not cover. Replace it before the cause reaches a log or reporter.
    const text = cause instanceof Error ? cause.message : String(cause);
    return new Error(
      text.replaceAll(token, "<redacted>").replaceAll(encodeURIComponent(token), "<redacted>"),
    );
  };
  const timeout =
    options.timeout === undefined
      ? Duration.seconds(30)
      : Duration.fromInputUnsafe(options.timeout);

  const call = <S extends Schema.ConstraintDecoder<unknown, never>>(
    method: string,
    body: Readonly<Record<string, unknown>>,
    resultSchema: S,
  ): Effect.Effect<S["Type"], TelegramError> =>
    Effect.gen(function* () {
      const request = yield* HttpClientRequest.post(
        `${baseUrl}/bot${Redacted.value(options.token)}/${method}`,
      ).pipe(
        HttpClientRequest.bodyJson(body),
        Effect.mapError((cause) =>
          telegramError(
            `telegram/${method}`,
            `Telegram ${method} body could not be encoded`,
            cause,
            {
              code: "telegram/transport",
              repair: "Report this as an Arona bug: the body builders should always encode.",
            },
          ),
        ),
      );

      const response = yield* options.http.execute(request).pipe(
        Effect.mapError((cause) =>
          telegramError(
            `telegram/${method}`,
            `Telegram ${method} request failed`,
            redactCause(cause),
            {
              code: "telegram/transport",
              repair: "Check network reachability and the Bot API base URL, then retry.",
              retryable: true,
            },
          ),
        ),
      );

      const json = yield* response.json.pipe(
        Effect.mapError((cause) =>
          telegramError(
            `telegram/${method}`,
            `Telegram ${method} returned HTTP ${response.status} without JSON`,
            cause,
            {
              code: "telegram/invalid-response",
              repair: "Check the Bot API status, then retry.",
              retryable: response.status >= 500,
              errorCode: response.status,
            },
          ),
        ),
      );

      const envelope = Option.getOrUndefined(
        Schema.decodeUnknownOption(TelegramApiEnvelopeSchema)(json),
      );
      if (envelope === undefined) {
        return yield* invalidResponse(method, json);
      }

      if (!envelope.ok) {
        const description = envelope.description ?? "unknown error";
        const errorCode = envelope.error_code ?? response.status;
        return yield* telegramError(
          `telegram/${method}`,
          `Telegram ${method} failed: ${description}`,
          envelope,
          {
            code: `telegram/${errorCode}`,
            repair:
              errorCode === 429
                ? "Wait for the retry_after window, then retry the call."
                : "Check the bot token, the chat id, and the Bot API parameters, then retry.",
            retryable: errorCode === 429 || errorCode >= 500,
            errorCode,
          },
        );
      }

      const decoded = Option.getOrUndefined(
        Schema.decodeUnknownOption(resultSchema)(envelope.result),
      );
      if (decoded === undefined) {
        return yield* invalidResponse(method, envelope.result);
      }
      return decoded;
    }).pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Effect.fail(
            telegramError(
              `telegram/${method}`,
              `Telegram ${method} timed out after ${Duration.toMillis(timeout)}ms`,
              new Error("Telegram Bot API timeout"),
              {
                code: "telegram/timeout",
                repair:
                  "Increase TelegramTimeout or check network reachability; the timeout stops the wait, not the remote call.",
                retryable: true,
              },
            ),
          ),
      }),
    );

  return {
    sendMessage: (request: SendMessageRequest) =>
      call("sendMessage", sendMessageBody(request), TelegramMessageResultSchema).pipe(
        Effect.map(messageOf),
      ),
    editMessage: (request: EditMessageRequest) =>
      call("editMessageText", editMessageBody(request), TelegramMessageResultSchema).pipe(
        Effect.map(messageOf),
      ),
    answerCallbackQuery: (request: AnswerCallbackQueryRequest) =>
      call("answerCallbackQuery", answerCallbackBody(request), Schema.Boolean).pipe(Effect.asVoid),
    sendChatAction: (request: SendChatActionRequest) =>
      call("sendChatAction", sendChatActionBody(request), Schema.Boolean).pipe(Effect.asVoid),
  };
};
