/**
 * Application surface for Slack bots.
 *
 * View helpers are plain functions. `component` defines a stateful component.
 * Host layers live on `SlackHost`. The wire lives on the `./transport`
 * subpath, so an application can provide its own transport.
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
  SlackMessageRootLike,
} from "./client";

export { SlackCommand, SlackCommandError } from "./commands/slack-command";
export type {
  ImplementedSlackCommand,
  SlackCommandContext,
  SlackCommandHandler,
  SlackCommandManifestEntry,
  SlackCommandOptions,
} from "./commands/slack-command";
export { commandManifest, defaultBotEvents, defaultBotScopes, manifest } from "./commands/manifest";
export type { SlackManifest, SlackManifestOptions } from "./commands/manifest";

export * as Render from "./render";

export { mountMessage, mountMessageScoped, renderMessage, SlackRenderError } from "./render";
export type { MountMessageOptions } from "./render";

export { Timer } from "@arona/core";
export type { PendingTimer, TimerOptions } from "@arona/core";

export { SlackHost, SlackHostError } from "./host";
export type { SlackHostOptions } from "./host";
export { runtime } from "./runtime";
export { MessageTarget, makeSlackMessageTarget } from "./host/target";
export type { SlackMessageTarget } from "./host/target";
export type { SlackMessageRoot } from "./host/root";

export type { ConfirmOptions } from "./types";
export {
  SlackCommandPayload,
  SlackOptionsPayload,
  SlackViewClosedPayload,
  SlackViewSubmissionPayload,
} from "./types";

export type {
  MessageRenderOptions,
  SlackActionPayload,
  SlackBlock,
  SlackCommandBody,
  SlackInteractionPayload,
  SlackMessage,
  SlackMessageRef,
  SlackModalClosePayload,
  SlackModalSubmitPayload,
  SlackModalValues,
  SlackModalView,
  SlackOpenViewRequest,
  SlackView,
  SlackViewStateValue,
  SlackWebClientShape,
} from "./types";
