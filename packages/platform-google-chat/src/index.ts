/**
 * Application surface for Google Chat apps.
 *
 * View helpers are plain functions. `component` defines a stateful component.
 * Host layers live on `GoogleChatHost`.
 */
export * from "./components";

export { component, Host } from "./vocabulary";
export type { Elements, H } from "./vocabulary";

export { GoogleChatHost } from "./host";
export { mountMessage, mountMessageScoped, renderMessage, GoogleChatRenderError } from "./render";
export type { MountMessageOptions } from "./render";

export { MessageTarget } from "./host/target";
export type { GoogleChatMessageTarget } from "./host/target";
export type { GoogleChatMessageRoot } from "./host/root";

export {
  GoogleChatTransport,
  googleChatTransportError,
  GoogleChatTransportError,
} from "./transport";
export type {
  GoogleChatActionPayload,
  GoogleChatMessageRef,
  GoogleChatReplyOption,
  GoogleChatSendRequest,
  GoogleChatTransportShape,
  GoogleChatUpdateRequest,
} from "./transport";

export { actionIdOf, serializeMessage } from "./serialize";
export * as Cards from "./schema";
export type {
  GoogleChatAction,
  GoogleChatActionMessage,
  GoogleChatActionParameter,
  GoogleChatButton,
  GoogleChatCard,
  GoogleChatCardAction,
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
export type { MessageRenderOptions } from "./types";
