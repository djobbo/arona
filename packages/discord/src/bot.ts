import { discordTransportCapabilities } from "@arona/transport-discord";
import type { Option } from "effect";
import type { ImplementedSlashCommand, SlashCommandJson } from "./commands/slash-command";
import { Intent, intentsOf } from "./model";

/**
 * The JSON description of a Discord bot.
 *
 * It is pure data with no service requirements, so tooling, tests and coding
 * agents can inspect a bot without building a layer or reading a process
 * environment.
 */
export interface DiscordBotManifest {
  readonly name: string;
  readonly platform: "discord";
  /** The intents bitfield the gateway needs. */
  readonly intents: number;
  /** Registration JSON for every command that has one. */
  readonly commands: ReadonlyArray<SlashCommandJson>;
  /** The capability matrix for every transport Arona ships. */
  readonly capabilities: typeof discordTransportCapabilities;
}

/** The declarative half of a Discord bot. */
export interface DiscordBotConfig<Commands extends readonly ImplementedSlashCommand[]> {
  readonly name: string;
  /** Commands installed on the client and registered with Discord. */
  readonly commands: Commands;
  /** A bitfield or a list of intent bits. Defaults to `Intent.Guilds`. */
  readonly intents?: number | ReadonlyArray<number> | undefined;
}

/**
 * A Discord bot as a value.
 *
 * `bot` is the composition root's declarative input: transports, runtimes and
 * deployment recipes consume it without changing the commands or components.
 */
export interface DiscordBot<Commands extends readonly ImplementedSlashCommand[]> {
  readonly name: string;
  readonly commands: Commands;
  readonly intents: number;
  readonly manifest: DiscordBotManifest;
}

const commandsJson = (
  commands: ReadonlyArray<ImplementedSlashCommand>,
): ReadonlyArray<SlashCommandJson> =>
  commands.flatMap((command) => (command.json === undefined ? [] : [command.json]));

const manifestOf = <Commands extends readonly ImplementedSlashCommand[]>(
  config: DiscordBotConfig<Commands>,
  intents: number,
): DiscordBotManifest => ({
  name: config.name,
  platform: "discord",
  intents,
  commands: commandsJson(config.commands),
  capabilities: discordTransportCapabilities,
});

/**
 * Declares a Discord bot.
 *
 * ```ts
 * const counterBot = Discord.bot({
 *   name: "counter",
 *   commands: [counter],
 *   intents: [Intent.Guilds],
 * });
 * ```
 */
export const bot = <const Commands extends readonly ImplementedSlashCommand[]>(
  config: DiscordBotConfig<Commands>,
): DiscordBot<Commands> => {
  const intents = intentsOf(config.intents ?? [Intent.Guilds]);
  return {
    name: config.name,
    commands: config.commands,
    intents,
    manifest: manifestOf(config, intents),
  };
};

/** Application identity and lifecycle options shared by every transport. */
export interface DiscordBotOptions {
  /** Defaults to the `BuildId` reference. */
  readonly build?: Option.Option<string> | undefined;
  /** Defaults to the `DiscordApplication` reference. */
  readonly clientId?: string | undefined;
  /** Defaults to the `DiscordApplication` reference; `None` registers globally. */
  readonly devGuildId?: Option.Option<string> | undefined;
}

/** Options passed to the transport-neutral Discord client core. */
export const clientOptionsOf = <Commands extends readonly ImplementedSlashCommand[]>(
  value: DiscordBot<Commands>,
  options: DiscordBotOptions,
) => ({
  commands: value.commands,
  ...(options.build === undefined ? {} : { build: options.build }),
  ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
  ...(options.devGuildId === undefined ? {} : { devGuildId: options.devGuildId }),
});
