/**
 * Application surface for Slack bots.
 *
 * View helpers are plain functions. `component` defines a stateful component.
 * Host layers live on `SlackHost`.
 */
export * from "./components";

export { component, Host } from "./vocabulary";
export type { Elements, H } from "./vocabulary";

export { AronaSlackClient, SlackClientError, SlackClientTimeout, SlackWebClient } from "./client";
export { AronaSlackClient as SlackClient } from "./client";
export type { AronaSlackClientOptions, AronaSlackClientShape } from "./client";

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

export { SlackHost, SlackHostError } from "./host";
export { MessageTarget } from "./host/target";
export type { SlackMessageTarget } from "./host/target";
export type { SlackMessageRoot } from "./host/root";

export type { ConfirmOptions } from "./types";
export type {
  MessageRenderOptions,
  SlackActionPayload,
  SlackBlock,
  SlackInteractionPayload,
  SlackMessage,
  SlackMessageRef,
  SlackModalSubmitPayload,
  SlackModalValues,
  SlackModalView,
  SlackOpenViewRequest,
  SlackViewSubmissionPayload,
  SlackWebClientShape,
} from "./types";
