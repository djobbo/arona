import { Cause, Duration, Effect, Exit, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { describe, expect, it } from "@effect/vitest";
import { TelegramError } from "./errors";
import { makeTelegramBotApi } from "./bot-api";

interface Captured {
  readonly url: string;
  readonly method: string;
  readonly contentType: string;
  readonly body: string;
}

const bodyText = (body: HttpBody.HttpBody): string =>
  body._tag === "Uint8Array" ? (body.text ?? new TextDecoder().decode(body.body)) : "";

const fakeClient = (response: unknown, calls: Captured[]): HttpClient.HttpClient =>
  HttpClient.make((request) => {
    calls.push({
      url: request.url,
      method: request.method,
      contentType: String(request.headers["content-type"] ?? ""),
      body: bodyText(request.body),
    });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });

const api = (response: unknown, calls: Captured[]) =>
  makeTelegramBotApi({
    token: Redacted.make("123:abc"),
    baseUrl: "http://bot.test",
    timeout: Duration.seconds(5),
    http: fakeClient(response, calls),
  });

describe("makeTelegramBotApi", () => {
  it.effect("posts a rendered message as JSON with MarkdownV2 and an inline keyboard", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const result = yield* api(
        { ok: true, result: { message_id: 7, chat: { id: 42 }, text: "Hello *Ada*" } },
        calls,
      ).sendMessage({
        chatId: "42",
        replyToMessageId: 3,
        message: {
          text: "Hello *Ada*",
          parseMode: "MarkdownV2",
          keyboard: [[{ text: "+1", callbackData: "tg1.test.a0" }]],
        },
      });

      expect(result).toEqual({ chatId: "42", messageId: 7, text: "Hello *Ada*" });
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url).toBe("http://bot.test/bot123:abc/sendMessage");
      expect(calls[0]?.contentType).toContain("application/json");
      expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
        chat_id: "42",
        text: "Hello *Ada*",
        parse_mode: "MarkdownV2",
        reply_markup: {
          inline_keyboard: [[{ text: "+1", callback_data: "tg1.test.a0" }]],
        },
        reply_parameters: { message_id: 3, allow_sending_without_reply: true },
      });
    }),
  );

  it.effect("edits an existing message by id", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      yield* api(
        { ok: true, result: { message_id: 9, chat: { id: 42 }, text: "next" } },
        calls,
      ).editMessage({
        chatId: "42",
        messageId: 9,
        message: { text: "next", keyboard: [] },
      });

      expect(calls[0]?.url).toBe("http://bot.test/bot123:abc/editMessageText");
      expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
        chat_id: "42",
        message_id: 9,
        text: "next",
      });
    }),
  );

  it.effect("answers a callback query and shows a typing action", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const transport = api({ ok: true, result: true }, calls);

      yield* transport.answerCallbackQuery({ callbackQueryId: "cb-1", text: "done" });
      yield* transport.sendChatAction({ chatId: "42", action: "typing" });

      expect(calls.map((call) => call.url)).toEqual([
        "http://bot.test/bot123:abc/answerCallbackQuery",
        "http://bot.test/bot123:abc/sendChatAction",
      ]);
      expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
        callback_query_id: "cb-1",
        text: "done",
      });
      expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({ chat_id: "42", action: "typing" });
    }),
  );

  it.effect("maps a Bot API error envelope to a coded TelegramError", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const error = yield* api(
        { ok: false, error_code: 400, description: "Bad Request: chat not found" },
        calls,
      )
        .sendMessage({ chatId: "missing", message: { text: "hi", keyboard: [] } })
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(TelegramError);
      expect(error.code).toBe("telegram/400");
      expect(error.errorCode).toBe(400);
      expect(error.retryable).toBe(false);
      expect(error.message).toContain("chat not found");
    }),
  );

  it.effect("marks a rate-limited call as retryable", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const error = yield* api(
        {
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 3",
          parameters: { retry_after: 3 },
        },
        calls,
      )
        .sendMessage({ chatId: "42", message: { text: "hi", keyboard: [] } })
        .pipe(Effect.flip);

      expect(error.code).toBe("telegram/429");
      expect(error.retryable).toBe(true);
    }),
  );

  it("builds without a live token and makes no call until asked", () => {
    const calls: Captured[] = [];
    const transport = api({ ok: true, result: true }, calls);
    expect(transport).toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it.live("fails with a timeout error when the Bot API does not answer", () =>
    Effect.gen(function* () {
      const transport = makeTelegramBotApi({
        token: Redacted.make("123:abc"),
        baseUrl: "http://bot.test",
        timeout: Duration.millis(10),
        http: HttpClient.make(() => Effect.never),
      });

      const error = yield* transport
        .sendMessage({ chatId: "42", message: { text: "hi", keyboard: [] } })
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(TelegramError);
      expect(error.code).toBe("telegram/timeout");
    }),
  );

  it.effect("redacts the bot token from a transport failure cause", () =>
    Effect.gen(function* () {
      const token = "123456:SECRET-TOKEN";
      const failing = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "boom" }),
          }),
        ),
      );
      const transport = makeTelegramBotApi({
        token: Redacted.make(token),
        baseUrl: "http://bot.test",
        timeout: Duration.seconds(1),
        http: failing,
      });

      const exit = yield* transport
        .sendMessage({ chatId: "42", message: { text: "hi", keyboard: [] } })
        .pipe(Effect.exit);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(TelegramError);
        if (error instanceof TelegramError) {
          expect(String(error.cause)).not.toContain(token);
          expect(String(error.cause)).toContain("<redacted>");
        }
      }
    }),
  );
});
