import { type View } from "effect/ui";
import { Predicate, Schema } from "effect";
import type { DiscordInteraction } from "../model";
import * as Discord from "../vocabulary";

/** What a command component reads from its surrounding `CommandProvider`. */
export interface CommandContext {
  readonly interaction: DiscordInteraction;
}

const CommandProps = Schema.Struct({
  interaction: Schema.Unknown,
});

export interface CommandProviderProps {
  readonly interaction: DiscordInteraction;
}

const isCommandProviderProps = (value: unknown): value is CommandProviderProps => {
  if (!Predicate.isObject(value)) return false;
  const interaction = value["interaction"];
  return Predicate.isObject(interaction) && typeof interaction["isChatInputCommand"] === "function";
};

/**
 * Shares the interaction with every component rendered inside the command's
 * view. Readers declare `reads: { command: CommandProvider }`.
 */
export const CommandProvider = Discord.component({
  name: "CommandProvider",
  props: CommandProps,
  model: Schema.Struct({}),
  message: Schema.Never,
  shares: ({ props }) => {
    if (!isCommandProviderProps(props)) {
      throw new Error("A CommandProvider needs an interaction prop");
    }
    return props;
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
});

/** Reads the shared interaction from a `CommandProvider`. */
export const commandContext = (context: CommandProviderProps): CommandContext => context;

export type CommandView<Msg> = View.WithTags<Msg, unknown, Discord.Elements>;
