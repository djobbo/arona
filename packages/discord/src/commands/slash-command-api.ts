import type { Component } from "@effect/ui";
import type { Layer } from "effect";
import { Schema } from "effect";
import { bind, type ImplementedSlashCommand } from "./implement-slash-command";
import type { SlashCommandConfig, SlashCommandOptionFields } from "./slash-command";
import * as Contract from "./slash-command";

interface SlashCommandImplementation {
  readonly component: Component.Any;
  readonly layer?: Layer.Layer<any, any, any> | undefined;
}

/**
 * Declares a complete Discord slash command.
 *
 * `SlashCommand.make` is the whole definition: name, description, option
 * schemas, permissions, component, and app layer. Register the returned command
 * through the client's `commands` option.
 *
 * Option helpers (`string`, `integer`, ...) declare Discord option metadata and
 * the params schema at the same time.
 */
export function make<
  const Name extends string,
  const Options extends SlashCommandOptionFields,
  ComponentType extends Component.Any,
>(
  name: Name,
  config: SlashCommandConfig<Options> &
    SlashCommandImplementation & {
      readonly options: Options;
      readonly component: ComponentType;
    } & (Schema.Struct.Type<Options> extends Component.Props<ComponentType>
      ? unknown
      : { readonly component: never }),
): ImplementedSlashCommand<Name, Schema.Struct.Type<Options>>;
export function make<const Name extends string, ComponentType extends Component.Any>(
  name: Name,
  config: SlashCommandConfig<{}> &
    SlashCommandImplementation & {
      readonly component: ComponentType;
    } & ({} extends Component.Props<ComponentType> ? unknown : { readonly component: never }),
): ImplementedSlashCommand<Name, {}>;
export function make(
  name: string,
  config: SlashCommandConfig & SlashCommandImplementation,
): ImplementedSlashCommand<string, object> {
  const { component, layer, ...contractConfig } = config;
  return bind(Contract.declare(name, contractConfig), {
    component,
    ...(layer === undefined ? {} : { layer }),
  });
}

/** The contract and implementation API for Discord slash commands. */
export const SlashCommand = {
  make,
  string: Contract.string,
  integer: Contract.integer,
  number: Contract.number,
  boolean: Contract.boolean,
  user: Contract.user,
  channel: Contract.channel,
  role: Contract.role,
  mentionable: Contract.mentionable,
  attachment: Contract.attachment,
} as const;

export type {
  SlashCommandAttachmentOptionOptions,
  SlashCommandBooleanOptionOptions,
  SlashCommandChannelOptionOptions,
  SlashCommandConfig,
  SlashCommandContract,
  SlashCommandJson,
  SlashCommandMentionableOptionOptions,
  SlashCommandNumberOptionOptions,
  SlashCommandOptionContract,
  SlashCommandOptionOptions,
  SlashCommandRoleOptionOptions,
  SlashCommandStringOptionOptions,
  SlashCommandUserOptionOptions,
} from "./slash-command";
export type { ImplementedSlashCommand, SlashCommandComponent } from "./implement-slash-command";
