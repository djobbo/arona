/**
 * Application surface for Microsoft Teams bots.
 *
 * Components are plain functions; `component` defines a stateful component.
 * The Adaptive Card schemas live on `@arona/platform-teams/card`, and the
 * transport roles on `@arona/platform-teams/transport`.
 */
export * from "./components";

export { component, Host, name, tags, vocabulary } from "./vocabulary";
export type { Elements, H, TeamsTag } from "./vocabulary";

export {
  TeamsHost,
  actionIdOfInvoke,
  create,
  createCapture,
} from "./host";
export type {
  TeamsDispatchOutcome,
  TeamsHostLayerOptions,
  TeamsHostOptions,
} from "./host";
export { MessageTarget, makeTeamsMessageTarget } from "./host/target";
export type { TeamsMessageRoot, TeamsMessageTarget } from "./host/target";

export * as Render from "./render";
export { mountMessage, mountMessageScoped, renderMessage, TeamsRenderError } from "./render";
export type { MountMessageOptions } from "./render";

export type {
  AdaptiveCardActionInvoke,
  AdaptiveCardInvoke,
  TeamsActivity,
  TeamsConversationReference,
  TeamsInvokePayload,
  TeamsResourceResponse,
} from "./transport/types";
export { makeTeamsInvokePayload } from "./transport/types";
export type { TeamsTransportShape } from "./transport/transport";
export type { TeamsCardSnapshot, TeamsMessage } from "./types";
