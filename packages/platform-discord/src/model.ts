import * as dfx from "@arona/transport-discord/types";
import { Data, type DateTime, type Effect } from "effect";
import type { DiscordMessageError } from "./errors";

/**
 * The Discord API surface Arona owns.
 *
 * These are structural types, not a re-export of a gateway library. The HTTP
 * interaction adapter, the gateway client, and the renderer all speak these
 * shapes, which keeps the rendering core independent of the transport.
 */

export type Snowflake = string;

/** Discord Gateway intents Arona exposes. */
export const Intent = {
  Guilds: dfx.GatewayIntentBits.Guilds,
  GuildMembers: dfx.GatewayIntentBits.GuildMembers,
  GuildModeration: dfx.GatewayIntentBits.GuildModeration,
  GuildEmojisAndStickers: dfx.GatewayIntentBits.GuildExpressions,
  GuildIntegrations: dfx.GatewayIntentBits.GuildIntegrations,
  GuildWebhooks: dfx.GatewayIntentBits.GuildWebhooks,
  GuildInvites: dfx.GatewayIntentBits.GuildInvites,
  GuildVoiceStates: dfx.GatewayIntentBits.GuildVoiceStates,
  GuildPresences: dfx.GatewayIntentBits.GuildPresences,
  GuildMessages: dfx.GatewayIntentBits.GuildMessages,
  GuildMessageReactions: dfx.GatewayIntentBits.GuildMessageReactions,
  GuildMessageTyping: dfx.GatewayIntentBits.GuildMessageTyping,
  DirectMessages: dfx.GatewayIntentBits.DirectMessages,
  DirectMessageReactions: dfx.GatewayIntentBits.DirectMessageReactions,
  DirectMessageTyping: dfx.GatewayIntentBits.DirectMessageTyping,
  MessageContent: dfx.GatewayIntentBits.MessageContent,
  GuildScheduledEvents: dfx.GatewayIntentBits.GuildScheduledEvents,
  AutoModerationConfiguration: dfx.GatewayIntentBits.AutoModerationConfiguration,
  AutoModerationExecution: dfx.GatewayIntentBits.AutoModerationExecution,
  GuildPolls: dfx.GatewayIntentBits.GuildMessagePolls,
} as const;

export type Intent = (typeof Intent)[keyof typeof Intent];

/** Combines a bitfield or a list of intent bits into one bitfield. */
export const intentsOf = (intents: number | ReadonlyArray<number>): number =>
  typeof intents === "number" ? intents : intents.reduce((mask, bit) => mask | bit, 0);

export interface DiscordUser {
  readonly id: Snowflake;
  readonly username: string;
  readonly discriminator?: string | undefined;
  readonly globalName?: string | null | undefined;
  readonly bot?: boolean | undefined;
  readonly avatar?: string | null | undefined;
  readonly system?: boolean | undefined;
  readonly banner?: string | null | undefined;
  readonly accentColor?: number | null | undefined;
}

export interface DiscordMember {
  readonly user?: DiscordUser | undefined;
  readonly nick?: string | null | undefined;
  readonly roles: ReadonlyArray<Snowflake>;
  readonly joinedAt?: string | null | undefined;
  readonly premiumSince?: string | null | undefined;
  readonly deaf?: boolean | undefined;
  readonly mute?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly permissions?: string | undefined;
}

export interface DiscordAttachment {
  readonly id: Snowflake;
  readonly filename?: string | undefined;
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly contentType?: string | null | undefined;
  readonly size?: number | undefined;
  readonly url?: string | undefined;
  readonly proxyUrl?: string | undefined;
  readonly height?: number | null | undefined;
  readonly width?: number | null | undefined;
}

/** An uploaded file plus the `attachment://` URL that refers to it. */
export type AttachmentData = string | Uint8Array | ArrayBuffer | Blob;

export interface MessageAttachment {
  readonly name: string;
  readonly data: AttachmentData;
  readonly description?: string | undefined;
}

export interface DiscordMessage {
  readonly id: Snowflake;
  readonly channelId: Snowflake;
  readonly guildId?: Snowflake | undefined;
  readonly content: string;
  readonly author: DiscordUser;
  readonly member?: DiscordMember | undefined;
  readonly channel?: DiscordChannel | undefined;
  readonly client?: unknown;
  readonly createdAt?: DateTime.Utc | undefined;
  edit(payload: unknown): Effect.Effect<DiscordMessage, DiscordMessageError>;
  reply(payload: unknown): Effect.Effect<DiscordMessage, DiscordMessageError>;
}

export interface DiscordChannel {
  readonly id: Snowflake;
  readonly guildId?: Snowflake | undefined;
  readonly name?: string | undefined;
  readonly client?: unknown;
  send(payload: unknown): Effect.Effect<DiscordMessage, DiscordMessageError>;
}

/** The options surface command handlers use. */
export interface DiscordCommandOptions {
  get(
    name: string,
  ): { readonly name: string; readonly type: number; readonly value?: unknown } | undefined;
  getFocused(): { readonly name: string; readonly value?: unknown } | undefined;
  getString(name: string): string | null;
  getInteger(name: string): number | null;
  getNumber(name: string): number | null;
  getBoolean(name: string): boolean | null;
  getUser(name: string): DiscordUser | null;
  getChannel(name: string): DiscordChannel | null;
  getRole(name: string): unknown;
  getMentionable(name: string): unknown;
  getAttachment(name: string): DiscordAttachment | null;
  getSubcommand(required?: boolean): string | null;
  getSubcommandGroup(required?: boolean): string | null;
}

export interface DiscordModalFields {
  getTextInputValue(customId: string): string;
  getStringSelectValues(customId: string): ReadonlyArray<string>;
  getSelectedUsers(customId: string, required?: boolean): any;
  getSelectedRoles(customId: string, required?: boolean): any;
  getSelectedChannels(customId: string, required?: boolean): any;
  getSelectedMentionables(customId: string, required?: boolean): any;
  getCheckbox(customId: string): boolean;
  getCheckboxGroup(customId: string): ReadonlyArray<string>;
  getRadioGroup(customId: string, required?: boolean): string | null;
  getUploadedFiles(customId: string, required?: boolean): any;
}

export interface DiscordInteraction {
  readonly id: Snowflake;
  readonly applicationId: Snowflake;
  readonly token: string;
  readonly type: number;
  readonly data?: Record<string, any> | undefined;
  readonly channelId?: Snowflake | undefined;
  readonly guildId?: Snowflake | undefined;
  readonly user?: DiscordUser | undefined;
  readonly member?: DiscordMember | undefined;
  readonly message?: DiscordMessage | undefined;
  readonly client?: unknown;
  readonly commandName?: string | undefined;
  readonly customId?: string | undefined;
  /** Present once the client has decoded the payload. */
  readonly kind?: DiscordInteractionKind | undefined;
  readonly values: ReadonlyArray<string>;
  readonly users?: { firstKey(): string | undefined } | undefined;
  readonly replied: boolean;
  readonly deferred: boolean;
  readonly options: DiscordCommandOptions;
  readonly fields: DiscordModalFields;
  isButton(): boolean;
  isStringSelectMenu(): boolean;
  isAnySelectMenu(): boolean;
  isModalSubmit(): boolean;
  isChatInputCommand(): boolean;
  isAutocomplete(): boolean;
  isRepliable(): boolean;
  reply(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  editReply(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  send(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  edit(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  update(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  followUp(payload: unknown): Effect.Effect<unknown, DiscordMessageError>;
  readonly deferUpdate: Effect.Effect<void, DiscordMessageError>;
  readonly deferReply: Effect.Effect<void, DiscordMessageError>;
  showModal(modal: unknown): Effect.Effect<void, DiscordMessageError>;
}

/**
 * The interaction decoded once at the HTTP or gateway boundary.
 * Effectful replies stay on {@link DiscordInteraction}; this is the variant.
 */
export type DiscordInteractionKind = Data.TaggedEnum<{
  Command: { readonly name: string };
  Autocomplete: { readonly name: string };
  Button: { readonly customId: string };
  Select: { readonly customId: string };
  Modal: { readonly customId: string };
  Unknown: {};
}>;
export const DiscordInteractionKind = Data.taggedEnum<DiscordInteractionKind>();

const predicate = (interaction: DiscordInteraction, method: keyof DiscordInteraction): boolean => {
  const candidate = interaction[method];
  return typeof candidate === "function" && candidate.call(interaction) === true;
};

/** Reads the decoded kind, or derives it from the legacy boolean predicates. */
export const discordInteractionKind = (interaction: DiscordInteraction): DiscordInteractionKind => {
  if (interaction.kind !== undefined) return interaction.kind;
  if (predicate(interaction, "isChatInputCommand")) {
    return DiscordInteractionKind.Command({ name: interaction.commandName ?? "" });
  }
  if (predicate(interaction, "isAutocomplete")) {
    return DiscordInteractionKind.Autocomplete({ name: interaction.commandName ?? "" });
  }
  if (predicate(interaction, "isButton")) {
    return DiscordInteractionKind.Button({ customId: interaction.customId ?? "" });
  }
  if (predicate(interaction, "isAnySelectMenu")) {
    return DiscordInteractionKind.Select({ customId: interaction.customId ?? "" });
  }
  if (predicate(interaction, "isModalSubmit")) {
    return DiscordInteractionKind.Modal({ customId: interaction.customId ?? "" });
  }
  return DiscordInteractionKind.Unknown();
};

/** Interaction payload aliases used by the element vocabulary. */
export type ButtonInteraction = DiscordInteraction;
export type StringSelectMenuInteraction = DiscordInteraction;
export type UserSelectMenuInteraction = DiscordInteraction;
export type RoleSelectMenuInteraction = DiscordInteraction;
export type MentionableSelectMenuInteraction = DiscordInteraction;
export type ChannelSelectMenuInteraction = DiscordInteraction;
export type Message = DiscordMessage;
export type SendableChannels = DiscordChannel;

/** A Components V2 component as sent over the wire. */
export type DiscordComponent = Record<string, unknown> & { readonly type: number };

export const ApplicationCommandOptionType = {
  Subcommand: dfx.ApplicationCommandOptionType.SUB_COMMAND,
  SubcommandGroup: dfx.ApplicationCommandOptionType.SUB_COMMAND_GROUP,
  String: dfx.ApplicationCommandOptionType.STRING,
  Integer: dfx.ApplicationCommandOptionType.INTEGER,
  Boolean: dfx.ApplicationCommandOptionType.BOOLEAN,
  User: dfx.ApplicationCommandOptionType.USER,
  Channel: dfx.ApplicationCommandOptionType.CHANNEL,
  Role: dfx.ApplicationCommandOptionType.ROLE,
  Mentionable: dfx.ApplicationCommandOptionType.MENTIONABLE,
  Number: dfx.ApplicationCommandOptionType.NUMBER,
  Attachment: dfx.ApplicationCommandOptionType.ATTACHMENT,
} as const;

export type ApplicationCommandOptionType =
  (typeof ApplicationCommandOptionType)[keyof typeof ApplicationCommandOptionType];

export const TextInputStyle = {
  Short: dfx.TextInputStyleTypes.SHORT,
  Paragraph: dfx.TextInputStyleTypes.PARAGRAPH,
} as const;

export type TextInputStyle = (typeof TextInputStyle)[keyof typeof TextInputStyle];
