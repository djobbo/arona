import { Effect } from "effect";
import type { TelegramError } from "./errors";
import type {
  AnswerCallbackQueryRequest,
  EditMessageRequest,
  SendChatActionRequest,
  SendMessageRequest,
  TelegramMessageResult,
  TelegramTransportShape,
} from "./types";

/** Knobs a test can use to make the fake behave like a failing Bot API. */
export interface FakeTelegramTransportOptions {
  /** Start message ids here; each send increments it. */
  readonly nextMessageId?: number | undefined;
  /** Fail every call with this error. */
  readonly failWith?: TelegramError | undefined;
}

/**
 * An in-memory transport.
 *
 * It records every call and returns the message object a real Bot API call
 * would return, so rendering, editing, routing, and typing are testable with no
 * token and no network.
 */
export class FakeTelegramTransport implements TelegramTransportShape {
  readonly sent: Array<SendMessageRequest> = [];
  readonly edited: Array<EditMessageRequest> = [];
  readonly answered: Array<AnswerCallbackQueryRequest> = [];
  readonly actions: Array<SendChatActionRequest> = [];
  readonly #failWith: TelegramError | undefined;
  #nextMessageId: number;

  constructor(options: FakeTelegramTransportOptions = {}) {
    this.#failWith = options.failWith;
    this.#nextMessageId = options.nextMessageId ?? 1;
  }

  #fail<A>(): Effect.Effect<A, TelegramError> | undefined {
    return this.#failWith === undefined ? undefined : Effect.fail(this.#failWith);
  }

  readonly sendMessage = (
    request: SendMessageRequest,
  ): Effect.Effect<TelegramMessageResult, TelegramError> => {
    const failure = this.#fail<TelegramMessageResult>();
    if (failure !== undefined) return failure;
    return Effect.sync(() => {
      this.sent.push(request);
      const messageId = this.#nextMessageId;
      this.#nextMessageId = messageId + 1;
      return { chatId: request.chatId, messageId, text: request.message.text };
    });
  };

  readonly editMessage = (
    request: EditMessageRequest,
  ): Effect.Effect<TelegramMessageResult, TelegramError> => {
    const failure = this.#fail<TelegramMessageResult>();
    if (failure !== undefined) return failure;
    return Effect.sync(() => {
      this.edited.push(request);
      return {
        chatId: request.chatId,
        messageId: request.messageId,
        text: request.message.text,
      };
    });
  };

  readonly answerCallbackQuery = (
    request: AnswerCallbackQueryRequest,
  ): Effect.Effect<void, TelegramError> => {
    const failure = this.#fail<void>();
    if (failure !== undefined) return failure;
    return Effect.sync(() => {
      this.answered.push(request);
    });
  };

  readonly sendChatAction = (
    request: SendChatActionRequest,
  ): Effect.Effect<void, TelegramError> => {
    const failure = this.#fail<void>();
    if (failure !== undefined) return failure;
    return Effect.sync(() => {
      this.actions.push(request);
    });
  };
}
