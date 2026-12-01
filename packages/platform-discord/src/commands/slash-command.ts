import type { Component } from "@effect/ui";
import { MessageSessionStore } from "@arona/core";
import { Effect, Layer, Schema } from "effect";
import { mountMessageWith, mountSessionMessageWith } from "../render/session";
import type { CommandClient, RegisteredCommand } from "../client/core";
import type {
  DiscordAttachment,
  DiscordChannel,
  DiscordCommandOptions,
  DiscordInteraction,
  DiscordUser,
} from "../model";
import { ApplicationCommandOptionType } from "../model";
import * as Discord from "../vocabulary";
import { CommandProvider } from "./command-provider";

const OptionMetadataKey = "@arona/platform-discord/SlashCommandOption";

type OptionData = Record<string, unknown>;

/** A schema field that decodes without Effect services. */
export type SlashCommandOptionField = Schema.Codec<unknown>;

/** Option fields accepted by a slash command contract. */
export type SlashCommandOptionFields = {
  readonly [name: string]: SlashCommandOptionField;
};

interface SlashCommandOptionMetadata {
  readonly type: ApplicationCommandOptionType;
  readonly required: boolean;
  readonly data: OptionData;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isSlashCommandOptionMetadata = (value: unknown): value is SlashCommandOptionMetadata => {
  if (!isRecord(value)) return false;
  if (typeof value["type"] !== "number") return false;
  if (typeof value["required"] !== "boolean") return false;
  return isRecord(value["data"]);
};

const optionMetadata = (schema: Schema.Constraint): SlashCommandOptionMetadata => {
  const metadata = Schema.resolveAnnotations(schema)?.[OptionMetadataKey];
  if (!isSlashCommandOptionMetadata(metadata)) {
    throw new Error(
      "Every slash command option must be declared with a SlashCommand option helper such as SlashCommand.string(...).",
    );
  }
  return metadata;
};

/** Metadata shared by every slash command option. */
export interface SlashCommandOptionOptions {
  /** The option description shown by Discord. */
  readonly description: string;
  /** Localized option names, keyed by Discord locale. */
  readonly nameLocalizations?: Record<string, string> | undefined;
  /** Localized option descriptions, keyed by Discord locale. */
  readonly descriptionLocalizations?: Record<string, string> | undefined;
}

export interface SlashCommandStringOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly autocomplete?: boolean | undefined;
  readonly choices?: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined;
}

export interface SlashCommandNumberOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
  readonly minValue?: number | undefined;
  readonly maxValue?: number | undefined;
  readonly autocomplete?: boolean | undefined;
  readonly choices?: ReadonlyArray<{ readonly name: string; readonly value: number }> | undefined;
}

export interface SlashCommandChannelOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
  /** Channel types Discord should suggest for this option. */
  readonly channelTypes?: ReadonlyArray<number> | undefined;
}

export interface SlashCommandBooleanOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
}

export interface SlashCommandUserOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
}

export interface SlashCommandRoleOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
}

export interface SlashCommandMentionableOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
}

export interface SlashCommandAttachmentOptionOptions extends SlashCommandOptionOptions {
  /** Whether Discord requires this option. Defaults to false. */
  readonly required?: boolean | undefined;
}

const baseOptionData = (options: SlashCommandOptionOptions): OptionData => ({
  description: options.description,
  ...(options.nameLocalizations === undefined
    ? {}
    : { name_localizations: options.nameLocalizations }),
  ...(options.descriptionLocalizations === undefined
    ? {}
    : { description_localizations: options.descriptionLocalizations }),
});

const annotateOption = <S extends Schema.Codec<unknown>>(
  schema: S,
  metadata: SlashCommandOptionMetadata,
): Schema.Codec<unknown> => {
  const annotated = schema.annotate({ [OptionMetadataKey]: metadata });
  return metadata.required
    ? annotated
    : Schema.optional(annotated).annotate({ [OptionMetadataKey]: metadata });
};

type RequiredOptions<Options extends { required?: boolean | undefined }> = Options & {
  readonly required: true;
};

type OptionalOptions<Options extends { required?: boolean | undefined }> = Options & {
  readonly required?: false | undefined;
};

export function string(options: RequiredOptions<SlashCommandStringOptionOptions>): Schema.String;
export function string(
  options: OptionalOptions<SlashCommandStringOptionOptions>,
): Schema.optional<Schema.String>;
export function string(options: SlashCommandStringOptionOptions): Schema.Codec<unknown>;
export function string(options: SlashCommandStringOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  const metadata: SlashCommandOptionMetadata = {
    type: ApplicationCommandOptionType.String,
    required,
    data: {
      ...baseOptionData(options),
      ...(options.minLength === undefined ? {} : { min_length: options.minLength }),
      ...(options.maxLength === undefined ? {} : { max_length: options.maxLength }),
      ...(options.autocomplete === undefined ? {} : { autocomplete: options.autocomplete }),
      ...(options.choices === undefined ? {} : { choices: options.choices }),
    },
  };
  return annotateOption(Schema.String, metadata);
}

export function integer(options: RequiredOptions<SlashCommandNumberOptionOptions>): Schema.Int;
export function integer(
  options: OptionalOptions<SlashCommandNumberOptionOptions>,
): Schema.optional<Schema.Int>;
export function integer(options: SlashCommandNumberOptionOptions): Schema.Codec<unknown>;
export function integer(options: SlashCommandNumberOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  const metadata: SlashCommandOptionMetadata = {
    type: ApplicationCommandOptionType.Integer,
    required,
    data: {
      ...baseOptionData(options),
      ...(options.minValue === undefined ? {} : { min_value: options.minValue }),
      ...(options.maxValue === undefined ? {} : { max_value: options.maxValue }),
      ...(options.autocomplete === undefined ? {} : { autocomplete: options.autocomplete }),
      ...(options.choices === undefined ? {} : { choices: options.choices }),
    },
  };
  return annotateOption(Schema.Int, metadata);
}

export function number(options: RequiredOptions<SlashCommandNumberOptionOptions>): Schema.Finite;
export function number(
  options: OptionalOptions<SlashCommandNumberOptionOptions>,
): Schema.optional<Schema.Finite>;
export function number(options: SlashCommandNumberOptionOptions): Schema.Codec<unknown>;
export function number(options: SlashCommandNumberOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  const metadata: SlashCommandOptionMetadata = {
    type: ApplicationCommandOptionType.Number,
    required,
    data: {
      ...baseOptionData(options),
      ...(options.minValue === undefined ? {} : { min_value: options.minValue }),
      ...(options.maxValue === undefined ? {} : { max_value: options.maxValue }),
      ...(options.autocomplete === undefined ? {} : { autocomplete: options.autocomplete }),
      ...(options.choices === undefined ? {} : { choices: options.choices }),
    },
  };
  return annotateOption(Schema.Finite, metadata);
}

export function boolean(options: RequiredOptions<SlashCommandBooleanOptionOptions>): Schema.Boolean;
export function boolean(
  options: OptionalOptions<SlashCommandBooleanOptionOptions>,
): Schema.optional<Schema.Boolean>;
export function boolean(options: SlashCommandBooleanOptionOptions): Schema.Codec<unknown>;
export function boolean(options: SlashCommandBooleanOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  const metadata: SlashCommandOptionMetadata = {
    type: ApplicationCommandOptionType.Boolean,
    required,
    data: baseOptionData(options),
  };
  return annotateOption(Schema.Boolean, metadata);
}

const isDiscordUser = (value: unknown): value is DiscordUser =>
  isRecord(value) && typeof value["id"] === "string";

const isDiscordChannel = (value: unknown): value is DiscordChannel =>
  isRecord(value) && typeof value["id"] === "string";

const isDiscordAttachment = (value: unknown): value is DiscordAttachment =>
  isRecord(value) && typeof value["id"] === "string";

const DiscordUserOption = Schema.declare(isDiscordUser, { title: "DiscordUser" });
const DiscordChannelOption = Schema.declare(isDiscordChannel, { title: "DiscordChannel" });
const DiscordAttachmentOption = Schema.declare(isDiscordAttachment, {
  title: "DiscordAttachment",
});

export function user(
  options: RequiredOptions<SlashCommandUserOptionOptions>,
): typeof DiscordUserOption;
export function user(
  options: OptionalOptions<SlashCommandUserOptionOptions>,
): Schema.optional<typeof DiscordUserOption>;
export function user(options: SlashCommandUserOptionOptions): Schema.Codec<unknown>;
export function user(options: SlashCommandUserOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  return annotateOption(DiscordUserOption, {
    type: ApplicationCommandOptionType.User,
    required,
    data: baseOptionData(options),
  });
}

export function channel(
  options: RequiredOptions<SlashCommandChannelOptionOptions>,
): typeof DiscordChannelOption;
export function channel(
  options: OptionalOptions<SlashCommandChannelOptionOptions>,
): Schema.optional<typeof DiscordChannelOption>;
export function channel(options: SlashCommandChannelOptionOptions): Schema.Codec<unknown>;
export function channel(options: SlashCommandChannelOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  return annotateOption(DiscordChannelOption, {
    type: ApplicationCommandOptionType.Channel,
    required,
    data: {
      ...baseOptionData(options),
      ...(options.channelTypes === undefined ? {} : { channel_types: options.channelTypes }),
    },
  });
}

export function role(options: RequiredOptions<SlashCommandRoleOptionOptions>): Schema.Unknown;
export function role(
  options: OptionalOptions<SlashCommandRoleOptionOptions>,
): Schema.optional<Schema.Unknown>;
export function role(options: SlashCommandRoleOptionOptions): Schema.Codec<unknown>;
export function role(options: SlashCommandRoleOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  return annotateOption(Schema.Unknown, {
    type: ApplicationCommandOptionType.Role,
    required,
    data: baseOptionData(options),
  });
}

export function mentionable(
  options: RequiredOptions<SlashCommandMentionableOptionOptions>,
): Schema.Unknown;
export function mentionable(
  options: OptionalOptions<SlashCommandMentionableOptionOptions>,
): Schema.optional<Schema.Unknown>;
export function mentionable(options: SlashCommandMentionableOptionOptions): Schema.Codec<unknown>;
export function mentionable(options: SlashCommandMentionableOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  return annotateOption(Schema.Unknown, {
    type: ApplicationCommandOptionType.Mentionable,
    required,
    data: baseOptionData(options),
  });
}

export function attachment(
  options: RequiredOptions<SlashCommandAttachmentOptionOptions>,
): typeof DiscordAttachmentOption;
export function attachment(
  options: OptionalOptions<SlashCommandAttachmentOptionOptions>,
): Schema.optional<typeof DiscordAttachmentOption>;
export function attachment(options: SlashCommandAttachmentOptionOptions): Schema.Codec<unknown>;
export function attachment(options: SlashCommandAttachmentOptionOptions): Schema.Codec<unknown> {
  const { required = false } = options;
  return annotateOption(DiscordAttachmentOption, {
    type: ApplicationCommandOptionType.Attachment,
    required,
    data: baseOptionData(options),
  });
}

type OptionReader = (options: DiscordCommandOptions, name: string) => unknown;

const optionReaders: Readonly<Record<number, OptionReader>> = {
  [ApplicationCommandOptionType.String]: (options, name) => options.getString(name),
  [ApplicationCommandOptionType.Integer]: (options, name) => options.getInteger(name),
  [ApplicationCommandOptionType.Boolean]: (options, name) => options.getBoolean(name),
  [ApplicationCommandOptionType.User]: (options, name) => options.getUser(name),
  [ApplicationCommandOptionType.Channel]: (options, name) => options.getChannel(name),
  [ApplicationCommandOptionType.Role]: (options, name) => options.getRole(name),
  [ApplicationCommandOptionType.Mentionable]: (options, name) => options.getMentionable(name),
  [ApplicationCommandOptionType.Number]: (options, name) => options.getNumber(name),
  [ApplicationCommandOptionType.Attachment]: (options, name) => options.getAttachment(name),
};

const readOptionValue = (
  type: ApplicationCommandOptionType,
  name: string,
  options: DiscordCommandOptions,
): unknown => {
  const reader = optionReaders[type];
  return reader === undefined ? options.get(name)?.value : reader(options, name);
};

/** One declared option, in a form the contract and runtime can inspect. */
export interface SlashCommandOptionContract {
  readonly name: string;
  readonly type: ApplicationCommandOptionType;
  readonly required: boolean;
  readonly json: OptionData;
  readonly read: (options: DiscordCommandOptions) => unknown;
}

/** The JSON shape Discord accepts for application command registration. */
export interface SlashCommandJson {
  readonly type: 1;
  readonly name: string;
  readonly description: string;
  readonly options?: ReadonlyArray<OptionData> | undefined;
  readonly default_member_permissions?: string | null | undefined;
  readonly dm_permission?: boolean | undefined;
  readonly nsfw?: boolean | undefined;
  readonly contexts?: ReadonlyArray<number> | undefined;
  readonly integration_types?: ReadonlyArray<number> | undefined;
  readonly name_localizations?: Record<string, string> | undefined;
  readonly description_localizations?: Record<string, string> | undefined;
}

/** The declarative half of a slash command. */
export interface SlashCommandContract<Name extends string = string, Params = object> {
  readonly name: Name;
  readonly description: string;
  readonly options: ReadonlyArray<SlashCommandOptionContract>;
  /** Decodes interaction options into the command's params. */
  readonly params: Schema.Codec<Params>;
  /** Registration JSON for Discord. */
  toJSON(): SlashCommandJson;
  /** Reads and validates the params for one interaction. */
  parse(options: DiscordCommandOptions): Params;
}

/** Top-level metadata for a slash command contract. */
export interface SlashCommandConfig<
  Options extends SlashCommandOptionFields = SlashCommandOptionFields,
> {
  /** The command description shown by Discord. */
  readonly description: string;
  /**
   * Option fields. Use the `SlashCommand` option helpers so each field carries
   * its Discord metadata and optionality.
   */
  readonly options?: Options | undefined;
  readonly defaultMemberPermissions?: string | bigint | number | null | undefined;
  readonly dmPermission?: boolean | undefined;
  readonly nsfw?: boolean | undefined;
  readonly contexts?: ReadonlyArray<number> | undefined;
  readonly integrationTypes?: ReadonlyArray<number> | undefined;
  readonly nameLocalizations?: Record<string, string> | undefined;
  readonly descriptionLocalizations?: Record<string, string> | undefined;
}

const optionalField = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });

const defaultPermissionsJson = (
  value: SlashCommandConfig["defaultMemberPermissions"],
): Pick<SlashCommandJson, "default_member_permissions"> => {
  if (value === undefined) return {};
  return { default_member_permissions: value === null ? null : value.toString() };
};

const optionsJson = (
  options: ReadonlyArray<SlashCommandOptionContract>,
): Pick<SlashCommandJson, "options"> =>
  options.length === 0 ? {} : { options: options.map((option) => option.json) };

const commandJson = (
  name: string,
  config: SlashCommandConfig,
  options: ReadonlyArray<SlashCommandOptionContract>,
): SlashCommandJson => ({
  type: 1,
  name,
  description: config.description,
  ...defaultPermissionsJson(config.defaultMemberPermissions),
  ...optionalField("dm_permission", config.dmPermission),
  ...optionalField("nsfw", config.nsfw),
  ...optionalField("contexts", config.contexts),
  ...optionalField("integration_types", config.integrationTypes),
  ...optionalField("name_localizations", config.nameLocalizations),
  ...optionalField("description_localizations", config.descriptionLocalizations),
  ...optionsJson(options),
});

const optionContracts = (
  fields: SlashCommandOptionFields,
): ReadonlyArray<SlashCommandOptionContract> =>
  Object.entries(fields).map(([name, field]) => {
    const metadata = optionMetadata(field);
    return {
      name,
      type: metadata.type,
      required: metadata.required,
      json: {
        type: metadata.type,
        name,
        ...metadata.data,
        ...(metadata.required ? { required: true } : {}),
      },
      read: (options: DiscordCommandOptions) => readOptionValue(metadata.type, name, options),
    };
  });

/** Declares a contract without the public overloads. */
export const declare = (
  name: string,
  config: SlashCommandConfig,
): SlashCommandContract<string, object> => {
  const fields = config.options ?? {};
  const options = optionContracts(fields);
  const params: Schema.Codec<Record<string, unknown>> = Schema.Struct(fields);
  const json = commandJson(name, config, options);

  return {
    name,
    description: config.description,
    options,
    params,
    toJSON: () => json,
    parse: (interactionOptions) => {
      const raw: Record<string, unknown> = {};
      for (const option of options) {
        const value = option.read(interactionOptions);
        if (value !== null && value !== undefined) raw[option.name] = value;
      }
      return Schema.decodeSync(params)(raw);
    },
  };
};

/* -------------------------------------------------------------------------- */
/* Implementation                                                             */
/* -------------------------------------------------------------------------- */

/** What a slash command implementation mounts. */
export type SlashCommandComponent = Component.Any;

/** The parts of an implementation that are checked separately from the contract. */
export interface BindSlashCommandOptions {
  readonly component: Component.Any;
  readonly layer?: Layer.Layer<any, never, never> | undefined;
}

/** A slash command implementation with its contract and registration JSON. */
export interface ImplementedSlashCommand<
  Name extends string = string,
  Params = object,
> extends RegisteredCommand<SlashCommandJson> {
  readonly name: Name;
  readonly contract: SlashCommandContract<Name, Params>;
  readonly component: Component.Any;
}

class InvalidCommandParams extends Schema.TaggedError<
  InvalidCommandParams,
  { readonly brand: unique symbol }
>()("InvalidCommandParams", {
  command: Schema.String,
  cause: Schema.Defect(),
}) {}

const createCommandHost = <Params>(
  component: SlashCommandComponent,
  params: Schema.Codec<Params>,
) =>
  Discord.component({
    name: "CommandHost",
    props: Schema.Struct({
      interaction: Schema.Unknown,
      params,
    }),
    model: Schema.Struct({}),
    message: Schema.Unknown,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      CommandProvider(h, {
        props: {
          interaction: h.props.interaction,
        },
        view: () => component(h, { props: h.props.params }),
      }),
  });

/** Binds a contract without re-checking component props. */
export const bind = <Name extends string, Params>(
  contract: SlashCommandContract<Name, Params>,
  options: BindSlashCommandOptions,
): ImplementedSlashCommand<Name, Params> => {
  const Host = createCommandHost(options.component, contract.params);
  const decodeProps = (stored: unknown, current: unknown) => {
    if (!isRecord(stored)) throw new Error(`Stored props for "${contract.name}" are invalid`);
    return {
      interaction: current,
      params: Schema.decodeUnknownSync(contract.params)(stored["params"]),
    };
  };

  const handler = (interaction: DiscordInteraction, client: CommandClient) =>
    Effect.gen(function* () {
      const params = yield* Effect.try({
        try: () => contract.parse(interaction.options),
        catch: (cause) => new InvalidCommandParams({ command: contract.name, cause }),
      });
      const props = { interaction, params };

      if (client.sessions !== undefined) {
        client.registerComponent(contract.name, Host, { decodeProps });
        yield* mountSessionMessageWith(client.wire, interaction, Host, props, {
          componentKey: contract.name,
          sessionProps: { params },
          build: client.build,
          ...(options.layer === undefined ? {} : { layer: options.layer }),
        }).pipe(Effect.provideService(MessageSessionStore, client.sessions), Effect.asVoid);
        return;
      }

      yield* mountMessageWith(
        client.wire,
        interaction,
        Host,
        props,
        options.layer === undefined ? {} : { layer: options.layer },
      ).pipe(Effect.asVoid);
    }).pipe(Effect.catchCause((cause) => Effect.logError("Slash command failed", cause)));

  return {
    name: contract.name,
    contract,
    component: options.component,
    json: contract.toJSON(),
    session: {
      key: contract.name,
      component: Host,
      decodeProps,
      ...(options.layer === undefined ? {} : { layer: options.layer }),
    },
    handler,
  };
};

/** Composes an application layer onto a command. */
export const provide = <Name extends string, Params>(
  command: ImplementedSlashCommand<Name, Params>,
  layer: Layer.Layer<any, never, never>,
): ImplementedSlashCommand<Name, Params> =>
  bind(command.contract, { component: command.component, layer });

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
    BindSlashCommandOptions & {
      readonly options: Options;
      readonly component: ComponentType;
    } & (Schema.Struct.Type<Options> extends Component.Props<ComponentType>
      ? unknown
      : { readonly component: never }),
): ImplementedSlashCommand<Name, Schema.Struct.Type<Options>>;
export function make<const Name extends string, ComponentType extends Component.Any>(
  name: Name,
  config: SlashCommandConfig<{}> &
    BindSlashCommandOptions & {
      readonly component: ComponentType;
    } & ({} extends Component.Props<ComponentType> ? unknown : { readonly component: never }),
): ImplementedSlashCommand<Name, {}>;
export function make(
  name: string,
  config: SlashCommandConfig & BindSlashCommandOptions,
): ImplementedSlashCommand<string, object> {
  const { component, layer, ...contractConfig } = config;
  return bind(declare(name, contractConfig), {
    component,
    ...(layer === undefined ? {} : { layer }),
  });
}

/** The contract and implementation API for Discord slash commands. */
export const SlashCommand = {
  make,
  provide,
  string,
  integer,
  number,
  boolean,
  user,
  channel,
  role,
  mentionable,
  attachment,
} as const;
