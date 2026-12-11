/**
 * Application surface for Telegram bots.
 *
 * View helpers are plain functions. `component` defines a stateful component.
 * Host layers live on `TelegramHost`. The wire lives on
 * `@arona/platform-telegram/transport`.
 */
export * from "./components";

export { component, Host } from "./vocabulary";
export type { Elements, H } from "./vocabulary";

export { AronaTelegramClient } from "./client";
export type { AronaTelegramClientShape, TelegramMessageRootLike } from "./client";

export { mountMessage, mountMessageScoped, renderMessage } from "./render";
export type { MountMessageOptions } from "./render";

export { TelegramHost } from "./host";
export { MessageTarget } from "./host/target";
export type { TelegramMessageTarget } from "./host/target";
export type { TelegramMessageRoot } from "./host/root";

export {
  CALLBACK_DATA_PREFIX,
  CALLBACK_DATA_SEPARATOR,
  CallbackDataError,
  MAX_CALLBACK_DATA_BYTES,
  callbackDataSchema,
  decodeCallbackData,
  encodeCallbackData,
} from "./serialize/callback-data";
export type { CallbackData } from "./serialize/callback-data";

export {
  MAX_BUTTON_TEXT_LENGTH,
  MAX_KEYBOARD_BUTTONS,
  MAX_MESSAGE_TEXT_LENGTH,
  TelegramSerializeError,
  callbackDataOf,
  escapeMarkdownV2,
  serializeMessage,
} from "./serialize";

export type {
  MessageRenderOptions,
  TelegramCallbackQuery,
  TelegramInlineButton,
  TelegramKeyboard,
  TelegramMessage,
  TelegramMessagePayload,
  TelegramMessageRef,
  TelegramUser,
} from "./types";
