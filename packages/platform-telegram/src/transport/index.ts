/**
 * Effect-native Telegram Bot API transport.
 *
 * `makeTelegramBotApi` owns the four Bot API calls Arona needs
 * (`sendMessage`, `editMessageText`, `answerCallbackQuery`,
 * `sendChatAction`) over an injected `HttpClient`. `TelegramTransport` is the
 * service the host renders through, and `FakeTelegramTransport` is the
 * in-memory implementation tests use.
 */
export * from "./errors";
export * from "./types";
export * from "./schema";
export * from "./bot-api";
export * from "./transport";
export * from "./testing";
