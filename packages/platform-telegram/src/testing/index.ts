import { Effect } from "effect";
import type { TelegramCallbackQuery, TelegramMessageRef, TelegramMessagePayload } from "../types";
import type { EditMessageRequest, SendMessageRequest } from "../transport/types";

export { FakeTelegramTransport } from "../transport/testing";
export type { FakeTelegramTransportOptions } from "../transport/testing";

/** A chat reference a test can override per field. */
export const messageRef = (overrides: Partial<TelegramMessageRef> = {}): TelegramMessageRef => ({
  chatId: "4242",
  ...overrides,
});

/** The inline keyboard Arona sent in a request, or an empty keyboard. */
export const keyboardOf = (
  request: SendMessageRequest | EditMessageRequest | undefined,
): TelegramMessagePayload["keyboard"] => request?.message.keyboard ?? [];

/** A fake callback query with a recorded Effect-native answer. */
export const fakeCallbackQuery = (data: string, overrides: Partial<TelegramCallbackQuery> = {}) => {
  const answers: boolean[] = [];
  const query: TelegramCallbackQuery = {
    id: "cb-1",
    data,
    answer: Effect.sync(() => {
      answers.push(true);
    }),
    ...overrides,
  };
  return { query, answers };
};
