import type { Duration, Effect } from "effect";
import type { TelegramError } from "./transport/errors";

/**
 * One inline keyboard button.
 *
 * A button either answers with a callback query (`callbackData`) or opens a
 * URL. Telegram requires one of the two, so callers never send neither.
 */
export interface TelegramInlineButton {
  readonly text: string;
  readonly callbackData?: string | undefined;
  readonly url?: string | undefined;
}

/** Rows of inline keyboard buttons, in Telegram's `inline_keyboard` shape. */
export type TelegramKeyboard = ReadonlyArray<ReadonlyArray<TelegramInlineButton>>;

/**
 * The rendered Telegram message Arona sends.
 *
 * `text` is the message body, `parseMode` is omitted for plain text, and
 * `keyboard` is empty when the message has no inline buttons.
 */
export interface TelegramMessagePayload {
  readonly text: string;
  readonly parseMode?: "MarkdownV2" | undefined;
  readonly keyboard: TelegramKeyboard;
}

/** The chat and message a rendered message lives in. */
export interface TelegramMessageRef {
  /** The numeric chat id, as a string. */
  readonly chatId: string;
  /** An existing message to edit instead of sending a new one. */
  readonly messageId?: number | undefined;
  /** Sends the first message as a reply to this message. */
  readonly replyToMessageId?: number | undefined;
}

/** The part of a Telegram message the message lifecycle keeps. */
export interface TelegramMessage {
  readonly chatId: string;
  readonly messageId: number;
  readonly text: string;
}

/** The user who pressed a button. */
export interface TelegramUser {
  readonly id: number;
  readonly isBot: boolean;
  readonly firstName?: string | undefined;
  readonly username?: string | undefined;
}

/**
 * A callback query delivered to Arona.
 *
 * `answer` is an Effect rather than a Promise: it is the Bot API call that
 * stops the client-side spinner, so it belongs to the transport's typed error
 * model.
 */
export interface TelegramCallbackQuery {
  /** The callback query id Telegram expects in `answerCallbackQuery`. */
  readonly id: string;
  /** The callback data carried by the pressed button. */
  readonly data: string;
  /** The chat the button lives in, when Telegram reports it. */
  readonly chatId?: string | undefined;
  /** The message the button belongs to, when Telegram reports it. */
  readonly messageId?: number | undefined;
  /** The user who pressed the button. */
  readonly from?: TelegramUser | undefined;
  /** Answers the callback query through the transport. */
  readonly answer: Effect.Effect<void, TelegramError>;
}

/** Options for rendering one Telegram message. */
export interface MessageRenderOptions {
  /** Shows "typing…" in the chat before the first send. Best effort. */
  readonly typing?: boolean | undefined;
  readonly unmountAfter?: Duration.Input | undefined;
}
