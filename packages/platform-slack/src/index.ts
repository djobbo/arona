/**
 * Application surface for Slack bots.
 *
 * View helpers are plain functions. `component` defines a stateful component.
 * Host layers live on `SlackHost`.
 */
export * from "./components";

export { component, Host } from "./vocabulary";
export type { Elements, H } from "./vocabulary";

export {
  AronaSlackClient,
  AronaSlackHttpClient,
  AronaClient,
  SlackClientError,
  SlackClientTimeout,
  SlackWebClient,
} from "./client";
export type {
  AronaClientShape,
  AronaSlackClientOptions,
  AronaSlackHttpClientOptions,
  AronaSlackHttpClientShape,
  AronaSlackSocketClientShape,
  SlackClientOptions,
} from "./client";
export * as Render from "./render";

export { mountMessage, mountMessageScoped, renderMessage, SlackRenderError } from "./render";
export type { MountMessageOptions } from "./render";

export { Timer } from "@arona/core";
export type { PendingTimer, TimerOptions } from "@arona/core";

export { SlackHost } from "./host";
export { runtime } from "./runtime";
export { MessageTarget, makeSlackMessageTarget } from "./host/target";
export type { SlackMessageTarget } from "./host/target";
export type { SlackMessageRoot } from "./host/root";

export type {
  MessageRenderOptions,
  SlackActionPayload,
  SlackBlock,
  SlackMessage,
  SlackMessageRef,
  SlackWebClientShape,
} from "./types";
