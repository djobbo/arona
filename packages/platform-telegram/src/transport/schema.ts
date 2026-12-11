import { Schema } from "effect";
import type {
  AnswerCallbackQueryRequest,
  EditMessageRequest,
  SendChatActionRequest,
  SendMessageRequest,
} from "./types";

/**
 * The wire schemas for the Bot API.
 *
 * Requests are built from these schema types so a body Arona sends is checked
 * against the shape Telegram documents. Responses are decoded with Schema
 * before any field is read.
 */

/** A chat object, reduced to the id Arona uses. */
const TelegramChatSchema = Schema.Struct({ id: Schema.Finite });

/** A Bot API user. */
export const TelegramUserSchema = Schema.Struct({
  id: Schema.Finite,
  is_bot: Schema.optional(Schema.Boolean),
  first_name: Schema.optional(Schema.String),
  username: Schema.optional(Schema.String),
});

/** One inline keyboard button, in Telegram's snake_case shape. */
export const TelegramInlineButtonWireSchema = Schema.Struct({
  text: Schema.String,
  callback_data: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
});

/** The `reply_markup` Arona sends. */
export const TelegramReplyMarkupSchema = Schema.Struct({
  inline_keyboard: Schema.Array(Schema.Array(TelegramInlineButtonWireSchema)),
});

/** The body of `sendMessage`. */
export const TelegramSendMessageBodySchema = Schema.Struct({
  chat_id: Schema.String,
  text: Schema.String,
  parse_mode: Schema.optional(Schema.String),
  reply_markup: Schema.optional(TelegramReplyMarkupSchema),
  reply_parameters: Schema.optional(
    Schema.Struct({
      message_id: Schema.Finite,
      allow_sending_without_reply: Schema.optional(Schema.Boolean),
    }),
  ),
});

/** The body of `editMessageText`. */
export const TelegramEditMessageBodySchema = Schema.Struct({
  chat_id: Schema.String,
  message_id: Schema.Finite,
  text: Schema.String,
  parse_mode: Schema.optional(Schema.String),
  reply_markup: Schema.optional(TelegramReplyMarkupSchema),
});

/** The body of `answerCallbackQuery`. */
export const TelegramAnswerCallbackBodySchema = Schema.Struct({
  callback_query_id: Schema.String,
  text: Schema.optional(Schema.String),
});

/** The body of `sendChatAction`. */
export const TelegramSendChatActionBodySchema = Schema.Struct({
  chat_id: Schema.String,
  action: Schema.String,
});

/** A message Telegram created or edited. */
export const TelegramMessageResultSchema = Schema.StructWithRest(
  Schema.Struct({
    message_id: Schema.Finite,
    text: Schema.optional(Schema.String),
    chat: TelegramChatSchema,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The Bot API response envelope. `result` stays unknown until the method reads it. */
export const TelegramApiEnvelopeSchema = Schema.StructWithRest(
  Schema.Struct({
    ok: Schema.Boolean,
    result: Schema.optional(Schema.Unknown),
    description: Schema.optional(Schema.String),
    error_code: Schema.optional(Schema.Finite),
    parameters: Schema.optional(
      Schema.Struct({
        retry_after: Schema.optional(Schema.Finite),
        migrate_to_chat_id: Schema.optional(Schema.Finite),
      }),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** A callback query as Telegram delivers it. */
export const TelegramCallbackQueryWireSchema = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String,
    data: Schema.optional(Schema.String),
    from: Schema.optional(TelegramUserSchema),
    message: Schema.optional(
      Schema.StructWithRest(
        Schema.Struct({
          message_id: Schema.Finite,
          chat: TelegramChatSchema,
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** One Bot API update. */
export const TelegramUpdateSchema = Schema.StructWithRest(
  Schema.Struct({
    update_id: Schema.Finite,
    callback_query: Schema.optional(TelegramCallbackQueryWireSchema),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export type TelegramUpdate = typeof TelegramUpdateSchema.Type;
export type TelegramCallbackQueryWire = typeof TelegramCallbackQueryWireSchema.Type;
export type TelegramApiEnvelope = typeof TelegramApiEnvelopeSchema.Type;

const replyMarkup = (
  message: SendMessageRequest["message"],
): typeof TelegramReplyMarkupSchema.Type | undefined =>
  message.keyboard.length === 0
    ? undefined
    : {
        inline_keyboard: message.keyboard.map((row) =>
          row.map((button) => ({
            text: button.text,
            ...(button.callbackData === undefined ? {} : { callback_data: button.callbackData }),
            ...(button.url === undefined ? {} : { url: button.url }),
          })),
        ),
      };

/** Builds the `sendMessage` body. */
export const sendMessageBody = (
  request: SendMessageRequest,
): typeof TelegramSendMessageBodySchema.Type => {
  const markup = replyMarkup(request.message);
  return {
    chat_id: request.chatId,
    text: request.message.text,
    ...(request.message.parseMode === undefined ? {} : { parse_mode: request.message.parseMode }),
    ...(markup === undefined ? {} : { reply_markup: markup }),
    ...(request.replyToMessageId === undefined
      ? {}
      : {
          reply_parameters: {
            message_id: request.replyToMessageId,
            allow_sending_without_reply: true,
          },
        }),
  };
};

/** Builds the `editMessageText` body. */
export const editMessageBody = (
  request: EditMessageRequest,
): typeof TelegramEditMessageBodySchema.Type => {
  const markup = replyMarkup(request.message);
  return {
    chat_id: request.chatId,
    message_id: request.messageId,
    text: request.message.text,
    ...(request.message.parseMode === undefined ? {} : { parse_mode: request.message.parseMode }),
    ...(markup === undefined ? {} : { reply_markup: markup }),
  };
};

/** Builds the `answerCallbackQuery` body. */
export const answerCallbackBody = (
  request: AnswerCallbackQueryRequest,
): typeof TelegramAnswerCallbackBodySchema.Type => ({
  callback_query_id: request.callbackQueryId,
  ...(request.text === undefined ? {} : { text: request.text }),
});

/** Builds the `sendChatAction` body. */
export const sendChatActionBody = (
  request: SendChatActionRequest,
): typeof TelegramSendChatActionBodySchema.Type => ({
  chat_id: request.chatId,
  action: request.action,
});
