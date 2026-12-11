/**
 * Application surface shared by the Node and Worker entries.
 *
 * Import `@arona/platform-discord` from Node, or
 * `@arona/platform-discord/worker` from a Worker. Both re-export this module.
 * Command option helpers live on `SlashCommand`. Host layers live on
 * `DiscordHost` in the Node entry.
 */

export * from "./components";

export { component, Host } from "./vocabulary";
export type { Elements, H } from "./vocabulary";

export { SlashCommand } from "./commands/slash-command";
export type {
  ImplementedSlashCommand,
  SlashCommandConfig,
  SlashCommandJson,
} from "./commands/slash-command";

export { CommandProvider } from "./commands/command-provider";
export type { CommandContext } from "./commands/command-provider";

export { commandSummaries, reloadCommands } from "./commands/reload-commands";
export type { CommandDefinition, ReloadCommandsOptions } from "./commands/reload-commands";
export { registerWorkerCommands } from "./commands/registration";
export type { RegisterWorkerCommandsOptions } from "./commands/registration";

export { Intent } from "./model";
export type {
  ButtonInteraction,
  ChannelSelectMenuInteraction,
  DiscordAttachment,
  DiscordChannel,
  DiscordCommandOptions,
  DiscordInteraction,
  DiscordMember,
  DiscordMessage,
  DiscordUser,
  MentionableSelectMenuInteraction,
  RoleSelectMenuInteraction,
  StringSelectMenuInteraction,
  UserSelectMenuInteraction,
} from "./model";

export { DiscordMessageError } from "./errors";
export type {
  InteractionRef,
  MessageRenderOptions,
  ModalSubmitPayload,
  ModalSubmitValues,
} from "./types";
export type { DiscordClientOptions, DiscordClientShape, RegisteredCommand } from "./client/core";
export { InteractionsClient } from "./client/core";
export { DiscordApplication } from "./client/core";
export { BuildId } from "./build";
export { MessageRootClient, Timer } from "@arona/core";
export type { MessageRootClientShape, PendingTimer, TimerOptions } from "@arona/core";
export type { DiscordWire } from "./wire";

export { DiscordRest, DiscordRestError, DiscordRestTimeout } from "./rest";
export type { DiscordRestOptions, DiscordRestShape } from "./rest";

export {
  createInteractionsHandler,
  Interactions,
  makeInteractionReliability,
  verifyDiscordSignature,
} from "./http";
export type {
  DiscordInteractionsHandlerOptions,
  InteractionDedupe,
  InteractionDrain,
  InteractionGate,
  InteractionReliability,
  InteractionReliabilityOptions,
  InteractionsLayerOptions,
  StoredResponse,
} from "./http";
