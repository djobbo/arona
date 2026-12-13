import type { Effect } from "effect";
import type {
  GoogleChatAction,
  GoogleChatActionMessage,
  GoogleChatCommon,
  GoogleChatMessage,
  GoogleChatMessagePayload,
  GoogleChatSpace,
  GoogleChatThread,
  GoogleChatUser,
} from "../schema";
import type { GoogleChatTransportError } from "./errors";

/** Where a rendered message lives. */
export interface GoogleChatMessageRef {
  /** The space resource name, for example `spaces/AAAAA`. */
  readonly space: string;
  /** Post as a reply in this thread. */
  readonly threadName?: string | undefined;
}

/** How Google Chat handles a reply when the thread is missing. */
export type GoogleChatReplyOption =
  | "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD"
  | "REPLY_MESSAGE_OR_FAIL";

/** A request to create a message. */
export interface GoogleChatSendRequest {
  readonly space: string;
  readonly message: GoogleChatMessagePayload;
  readonly thread?: GoogleChatThread | undefined;
  readonly messageReplyOption?: GoogleChatReplyOption | undefined;
  /** An idempotency key, when the caller supplies one. */
  readonly requestId?: string | undefined;
}

/** A request to edit a message in place. */
export interface GoogleChatUpdateRequest {
  readonly messageName: string;
  readonly message: GoogleChatMessagePayload;
  /** Defaults to `cardsV2,text`. */
  readonly updateMask?: string | undefined;
}

/**
 * The wire surface Arona uses for Google Chat.
 *
 * It is deliberately smaller than the Chat API: send one message and replace
 * one message. The adapter can therefore be a fake in tests, a webhook client,
 * or a thin HTTP layer without pulling a Google SDK into the runtime.
 */
export interface GoogleChatTransportShape {
  readonly send: (
    request: GoogleChatSendRequest,
  ) => Effect.Effect<GoogleChatMessage, GoogleChatTransportError>;
  readonly update: (
    request: GoogleChatUpdateRequest,
  ) => Effect.Effect<GoogleChatMessage, GoogleChatTransportError>;
}

/**
 * A card action delivered to Arona.
 *
 * `ack` is an Effect rather than a Promise: acknowledging is an HTTP write, so
 * it belongs to the transport's typed error model.
 */
export interface GoogleChatActionPayload {
  readonly action: GoogleChatAction;
  readonly user?: GoogleChatUser | undefined;
  readonly space?: GoogleChatSpace | undefined;
  readonly message?: GoogleChatActionMessage | undefined;
  readonly thread?: GoogleChatThread | undefined;
  readonly common?: GoogleChatCommon | undefined;
  readonly ack: Effect.Effect<void, GoogleChatTransportError>;
}
