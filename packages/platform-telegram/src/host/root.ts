import type { BotMessageRoot } from "@arona/core";
import type { TelegramHost } from "./index";
import type { TelegramCallbackQuery, TelegramMessage, TelegramMessagePayload } from "../types";

/** The explicit lifecycle handle for one Telegram message. */
export type TelegramMessageRoot = BotMessageRoot<
  TelegramHost,
  TelegramMessage,
  TelegramMessagePayload,
  TelegramCallbackQuery
>;
