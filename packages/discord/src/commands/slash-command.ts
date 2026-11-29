import { Schema } from "effect";
import type {
  DiscordAttachment,
  DiscordChannel,
  DiscordCommandOptions,
  DiscordUser,
} from "../model";
import { ApplicationCommandOptionType } from "../model";

const OptionMetadataKey = "@arona/discord/SlashCommandOption";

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

const readOptionValue = (
  type: ApplicationCommandOptionType,
  name: string,
  options: DiscordCommandOptions,
): unknown => {
  switch (type) {
    case ApplicationCommandOptionType.String:
      return options.getString(name);
    case ApplicationCommandOptionType.Integer:
      return options.getInteger(name);
    case ApplicationCommandOptionType.Boolean:
      return options.getBoolean(name);
    case ApplicationCommandOptionType.User:
      return options.getUser(name);
    case ApplicationCommandOptionType.Channel:
      return options.getChannel(name);
    case ApplicationCommandOptionType.Role:
      return options.getRole(name);
    case ApplicationCommandOptionType.Mentionable:
      return options.getMentionable(name);
    case ApplicationCommandOptionType.Number:
      return options.getNumber(name);
    case ApplicationCommandOptionType.Attachment:
      return options.getAttachment(name);
    default:
      return options.get(name)?.value;
  }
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

const commandJson = (
  name: string,
  config: SlashCommandConfig,
  options: ReadonlyArray<SlashCommandOptionContract>,
): SlashCommandJson => ({
  type: 1,
  name,
  description: config.description,
  ...(config.defaultMemberPermissions === undefined
    ? {}
    : {
        default_member_permissions:
          config.defaultMemberPermissions === null
            ? null
            : config.defaultMemberPermissions.toString(),
      }),
  ...(config.dmPermission === undefined ? {} : { dm_permission: config.dmPermission }),
  ...(config.nsfw === undefined ? {} : { nsfw: config.nsfw }),
  ...(config.contexts === undefined ? {} : { contexts: config.contexts }),
  ...(config.integrationTypes === undefined ? {} : { integration_types: config.integrationTypes }),
  ...(config.nameLocalizations === undefined
    ? {}
    : { name_localizations: config.nameLocalizations }),
  ...(config.descriptionLocalizations === undefined
    ? {}
    : { description_localizations: config.descriptionLocalizations }),
  ...(options.length === 0 ? {} : { options: options.map((option) => option.json) }),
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

/**
 * Declares a slash command contract without its component.
 *
 * The public entry point is `SlashCommand.make`, which includes the component
 * and layer in the same definition.
 */
export function make<const Name extends string, const Options extends SlashCommandOptionFields>(
  name: Name,
  config: SlashCommandConfig<Options> & { readonly options: Options },
): SlashCommandContract<Name, Schema.Struct.Type<Options>>;
export function make<const Name extends string>(
  name: Name,
  config: SlashCommandConfig<{}>,
): SlashCommandContract<Name, {}>;
export function make(
  name: string,
  config: SlashCommandConfig,
): SlashCommandContract<string, object> {
  return declare(name, config);
}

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
