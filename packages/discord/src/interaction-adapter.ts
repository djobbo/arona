import type { ChatInputCommandInteraction, Interaction, Message } from "discord.js";
import type { SlashCommandInteraction } from "./commands/command-builder";
import type { RestInteraction } from "./http";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const hasMethod = (value: Record<string, unknown>, name: string): boolean =>
  typeof value[name] === "function";

const toInteraction = (value: unknown): Interaction => value as Interaction;
const toRestInteraction = (value: unknown): RestInteraction => value as RestInteraction;
const toMessage = (value: unknown): Message => value as Message;
const toChatInputCommandInteraction = (value: unknown): ChatInputCommandInteraction =>
  value as ChatInputCommandInteraction;
const toSlashCommandInteraction = <Params>(value: unknown): SlashCommandInteraction<Params> =>
  value as SlashCommandInteraction<Params>;

/**
 * Adapts the HTTP interaction shim to the discord.js interaction surface after
 * checking the methods the shared interaction pipeline calls. The HTTP shim is
 * intentionally smaller than discord.js's runtime interaction; both satisfy the
 * same command and component paths used by the client.
 */
export const asDiscordInteraction = (value: unknown): Interaction => {
  if (
    !isRecord(value) ||
    !hasMethod(value, "isChatInputCommand") ||
    !hasMethod(value, "isRepliable") ||
    !hasMethod(value, "reply") ||
    !hasMethod(value, "deferUpdate")
  ) {
    throw new Error("Value does not implement the Discord interaction surface");
  }
  return toInteraction(value);
};

/** Adapts a discord.js interaction to the HTTP shim after checking its boundary methods. */
export const asRestInteraction = (value: unknown): RestInteraction => {
  if (
    !isRecord(value) ||
    !("options" in value) ||
    !("client" in value) ||
    !hasMethod(value, "reply")
  ) {
    throw new Error("Value does not implement the HTTP interaction surface");
  }
  return toRestInteraction(value);
};

/** Adapts a test/transport message after checking the edit method the target calls. */
export const asDiscordMessage = (value: unknown): Message => {
  if (!isRecord(value) || !hasMethod(value, "edit")) {
    throw new Error("Value does not implement the Discord message surface");
  }
  return toMessage(value);
};

/** Adapts a chat-input interaction after checking the options surface. */
export const asChatInputCommandInteraction = (value: unknown): ChatInputCommandInteraction => {
  if (!isRecord(value) || !("options" in value)) {
    throw new Error("Value does not implement the chat-input interaction surface");
  }
  return toChatInputCommandInteraction(value);
};

/** Adapts a rendered command handler value after checking its command fields. */
export const asSlashCommandInteraction = <Params>(
  value: unknown,
): SlashCommandInteraction<Params> => {
  if (!isRecord(value) || typeof value["commandName"] !== "string" || !("params" in value)) {
    throw new Error("Value does not implement the slash-command interaction surface");
  }
  return toSlashCommandInteraction<Params>(value);
};
