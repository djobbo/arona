import type { Duration } from "effect";

export type {
  GoogleChatAction,
  GoogleChatActionMessage,
  GoogleChatActionParameter,
  GoogleChatButton,
  GoogleChatCard,
  GoogleChatCardHeader,
  GoogleChatCardWithId,
  GoogleChatCommon,
  GoogleChatDecoratedText,
  GoogleChatIcon,
  GoogleChatImage,
  GoogleChatMessage,
  GoogleChatMessagePayload,
  GoogleChatOnClick,
  GoogleChatOpenLink,
  GoogleChatSection,
  GoogleChatSelectionInput,
  GoogleChatSelectionItem,
  GoogleChatSelectionType,
  GoogleChatSpace,
  GoogleChatTextParagraph,
  GoogleChatThread,
  GoogleChatUser,
  GoogleChatWidget,
} from "./schema";
export type {
  GoogleChatActionPayload,
  GoogleChatMessageRef,
  GoogleChatReplyOption,
  GoogleChatSendRequest,
  GoogleChatTransportShape,
  GoogleChatUpdateRequest,
} from "./transport/types";
export type { GoogleChatTransportError } from "./transport/errors";

/** Options shared by every Google Chat render. */
export interface MessageRenderOptions {
  /** Reply in `ref.threadName` when it is set. Defaults to true. */
  readonly replyInThread?: boolean | undefined;
  readonly unmountAfter?: Duration.Input | undefined;
}
