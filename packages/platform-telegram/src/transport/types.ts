import type { Effect } from "effect";
import type { TelegramMessagePayload } from "../types";
import type { TelegramError } from "./errors";

/** The Bot API chat actions Arona models. */
export type TelegramChatAction =
  | "typing"
  | "upload_photo"
  | "record_video"
  | "upload_video"
  | "record_voice"
  | "upload_voice"
  | "upload_document"
  | "choose_sticker"
  | "find_location"
  | "record_video_note"
  | "upload_video_note";

/** Sends a rendered message to a chat. */
export interface SendMessageRequest {
  readonly chatId: string;
  readonly message: TelegramMessagePayload;
  readonly replyToMessageId?: number | undefined;
}

/** Replaces the text and keyboard of an existing message. */
export interface EditMessageRequest {
  readonly chatId: string;
  readonly messageId: number;
  readonly message: TelegramMessagePayload;
}

/** Stops the client-side spinner for one callback query. */
export interface AnswerCallbackQueryRequest {
  readonly callbackQueryId: string;
  /** A short notification shown to the user. */
  readonly text?: string | undefined;
}

/** Shows a status such as "typing" in a chat. */
export interface SendChatActionRequest {
  readonly chatId: string;
  readonly action: TelegramChatAction;
}

/** What a sent or edited message looks like to Arona. */
export interface TelegramMessageResult {
  readonly chatId: string;
  readonly messageId: number;
  readonly text: string;
}

/**
 * The transport interface.
 *
 * Arona's host and message target depend on this shape, never on the Bot API
 * HTTP client, so a fake, a queue, or another runtime can stand in. Every
 * method returns an Effect with a typed `TelegramError` channel.
 */
export interface TelegramTransportShape {
  readonly sendMessage: (
    request: SendMessageRequest,
  ) => Effect.Effect<TelegramMessageResult, TelegramError>;
  readonly editMessage: (
    request: EditMessageRequest,
  ) => Effect.Effect<TelegramMessageResult, TelegramError>;
  readonly answerCallbackQuery: (
    request: AnswerCallbackQueryRequest,
  ) => Effect.Effect<void, TelegramError>;
  readonly sendChatAction: (request: SendChatActionRequest) => Effect.Effect<void, TelegramError>;
}
