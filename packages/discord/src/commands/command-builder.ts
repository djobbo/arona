// fallow-ignore-file unused-class-member -- public builder API for application commands
// Arona's Discord command builder. It produces the same application-command
// JSON Discord accepts without depending on a gateway library.

import {
  ApplicationCommandOptionType,
  type ChatInputCommandInteraction,
  type DiscordCommandOptions,
} from "../model";

type Json = Record<string, unknown>;

class SlashCommandOptionBase<Name extends string, _Required extends boolean> {
  readonly type: number;
  name: Name | string = "";
  readonly data: Json = {};
  required: boolean = false;

  constructor(type: number) {
    this.type = type;
  }

  setName<N extends string>(name: N) {
    this.name = name;
    return this as unknown as this & { readonly _name: N };
  }

  setDescription(description: string) {
    this.data["description"] = description;
    return this;
  }

  setRequired<Req extends boolean>(required: Req) {
    this.required = required;
    return this as unknown as this & { readonly _required: Req };
  }

  setNameLocalizations(localizations: Record<string, string>) {
    this.data["name_localizations"] = localizations;
    return this;
  }

  setDescriptionLocalizations(localizations: Record<string, string>) {
    this.data["description_localizations"] = localizations;
    return this;
  }

  setAutocomplete(autocomplete: boolean) {
    this.data["autocomplete"] = autocomplete;
    return this;
  }

  toJSON(): Json {
    return {
      type: this.type,
      name: this.name,
      ...this.data,
      ...(this.required ? { required: true } : {}),
    };
  }
}

export class SlashCommandStringOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.String);
  }

  setMinLength(min: number) {
    this.data["min_length"] = min;
    return this;
  }

  setMaxLength(max: number) {
    this.data["max_length"] = max;
    return this;
  }

  addChoices(...choices: ReadonlyArray<{ name: string; value: string }>) {
    this.data["choices"] = [...((this.data["choices"] as unknown[] | undefined) ?? []), ...choices];
    return this;
  }

  setChoices(...choices: ReadonlyArray<{ name: string; value: string }>) {
    this.data["choices"] = choices;
    return this;
  }
}

export class SlashCommandIntegerOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Integer);
  }

  setMinValue(min: number) {
    this.data["min_value"] = min;
    return this;
  }

  setMaxValue(max: number) {
    this.data["max_value"] = max;
    return this;
  }

  addChoices(...choices: ReadonlyArray<{ name: string; value: number }>) {
    this.data["choices"] = [...((this.data["choices"] as unknown[] | undefined) ?? []), ...choices];
    return this;
  }

  setChoices(...choices: ReadonlyArray<{ name: string; value: number }>) {
    this.data["choices"] = choices;
    return this;
  }
}

export class SlashCommandNumberOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Number);
  }

  setMinValue(min: number) {
    this.data["min_value"] = min;
    return this;
  }

  setMaxValue(max: number) {
    this.data["max_value"] = max;
    return this;
  }

  addChoices(...choices: ReadonlyArray<{ name: string; value: number }>) {
    this.data["choices"] = [...((this.data["choices"] as unknown[] | undefined) ?? []), ...choices];
    return this;
  }

  setChoices(...choices: ReadonlyArray<{ name: string; value: number }>) {
    this.data["choices"] = choices;
    return this;
  }
}

export class SlashCommandBooleanOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Boolean);
  }
}

export class SlashCommandUserOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.User);
  }
}

export class SlashCommandChannelOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Channel);
  }

  addChannelTypes(...channelTypes: ReadonlyArray<number>) {
    this.data["channel_types"] = [
      ...((this.data["channel_types"] as unknown[] | undefined) ?? []),
      ...channelTypes,
    ];
    return this;
  }

  setChannelTypes(...channelTypes: ReadonlyArray<number>) {
    this.data["channel_types"] = channelTypes;
    return this;
  }
}

export class SlashCommandRoleOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Role);
  }
}

export class SlashCommandMentionableOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Mentionable);
  }
}

export class SlashCommandAttachmentOption<
  Name extends string = never,
  Required extends boolean = false,
> extends SlashCommandOptionBase<Name, Required> {
  constructor() {
    super(ApplicationCommandOptionType.Attachment);
  }
}

export type SlashCommandOption =
  | SlashCommandStringOption<any, any>
  | SlashCommandIntegerOption<any, any>
  | SlashCommandNumberOption<any, any>
  | SlashCommandBooleanOption<any, any>
  | SlashCommandUserOption<any, any>
  | SlashCommandChannelOption<any, any>
  | SlashCommandRoleOption<any, any>
  | SlashCommandMentionableOption<any, any>
  | SlashCommandAttachmentOption<any, any>;

type OptionFactory<Option> = Option | ((option: Option) => Option);

const optionValue = <Option>(value: OptionFactory<Option>, create: () => Option): Option =>
  typeof value === "function" ? (value as (option: Option) => Option)(create()) : value;

export class SlashCommandBuilder<Params = object> {
  name = "";
  readonly params: Array<{ name: string; type: number }> = [];
  readonly #data: Json = {};
  readonly #options: SlashCommandOption[] = [];

  setName(name: string) {
    this.name = name;
    return this;
  }

  setDescription(description: string) {
    this.#data["description"] = description;
    return this;
  }

  setDefaultMemberPermissions(permissions: string | bigint | number | null) {
    this.#data["default_member_permissions"] = permissions === null ? null : permissions.toString();
    return this;
  }

  setDMPermission(enabled: boolean) {
    this.#data["dm_permission"] = enabled;
    return this;
  }

  setNSFW(enabled = true) {
    this.#data["nsfw"] = enabled;
    return this;
  }

  setContexts(...contexts: ReadonlyArray<number>) {
    this.#data["contexts"] = contexts;
    return this;
  }

  setIntegrationTypes(...types: ReadonlyArray<number>) {
    this.#data["integration_types"] = types;
    return this;
  }

  setNameLocalizations(localizations: Record<string, string>) {
    this.#data["name_localizations"] = localizations;
    return this;
  }

  setDescriptionLocalizations(localizations: Record<string, string>) {
    this.#data["description_localizations"] = localizations;
    return this;
  }

  addTypedStringOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getString"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandStringOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandStringOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.String });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedIntegerOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getInteger"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandIntegerOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandIntegerOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.Integer });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedBooleanOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getBoolean"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandBooleanOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandBooleanOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.Boolean });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedUserOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getUser"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandUserOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandUserOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.User });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedChannelOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getChannel"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandChannelOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandChannelOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.Channel });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedRoleOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getRole"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandRoleOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandRoleOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.Role });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedMentionableOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getMentionable"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandMentionableOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandMentionableOption<Name, Required>());
    this.#options.push(option);
    this.params.push({
      name: option.name as Name,
      type: ApplicationCommandOptionType.Mentionable,
    });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedNumberOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getNumber"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandNumberOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandNumberOption<Name, Required>());
    this.#options.push(option);
    this.params.push({ name: option.name as Name, type: ApplicationCommandOptionType.Number });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  addTypedAttachmentOption<
    Name extends string,
    Required extends boolean,
    OptionType extends Exclude<
      ReturnType<ChatInputCommandInteraction["options"]["getAttachment"]>,
      null | undefined
    >,
  >(
    options: OptionFactory<SlashCommandAttachmentOption<Name, Required>>,
  ): SlashCommandBuilder<
    Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
  > {
    const option = optionValue(options, () => new SlashCommandAttachmentOption<Name, Required>());
    this.#options.push(option);
    this.params.push({
      name: option.name as Name,
      type: ApplicationCommandOptionType.Attachment,
    });
    return this as unknown as SlashCommandBuilder<
      Params & (Required extends true ? { [K in Name]: OptionType } : { [K in Name]?: OptionType })
    >;
  }

  /** @deprecated Use `addTypedStringOption` instead */
  addStringOption(options: OptionFactory<SlashCommandStringOption>): this {
    return this.addTypedStringOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedIntegerOption` instead */
  addIntegerOption(options: OptionFactory<SlashCommandIntegerOption>): this {
    return this.addTypedIntegerOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedBooleanOption` instead */
  addBooleanOption(options: OptionFactory<SlashCommandBooleanOption>): this {
    return this.addTypedBooleanOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedUserOption` instead */
  addUserOption(options: OptionFactory<SlashCommandUserOption>): this {
    return this.addTypedUserOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedChannelOption` instead */
  addChannelOption(options: OptionFactory<SlashCommandChannelOption>): this {
    return this.addTypedChannelOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedRoleOption` instead */
  addRoleOption(options: OptionFactory<SlashCommandRoleOption>): this {
    return this.addTypedRoleOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedMentionableOption` instead */
  addMentionableOption(options: OptionFactory<SlashCommandMentionableOption>): this {
    return this.addTypedMentionableOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedNumberOption` instead */
  addNumberOption(options: OptionFactory<SlashCommandNumberOption>): this {
    return this.addTypedNumberOption(options) as unknown as this;
  }
  /** @deprecated Use `addTypedAttachmentOption` instead */
  addAttachmentOption(options: OptionFactory<SlashCommandAttachmentOption>): this {
    return this.addTypedAttachmentOption(options) as unknown as this;
  }

  toJSON(): Json {
    return {
      type: 1,
      name: this.name,
      ...this.#data,
      description: (this.#data["description"] as string | undefined) ?? "",
      ...(this.#options.length === 0
        ? {}
        : { options: this.#options.map((option) => option.toJSON()) }),
    };
  }
}

export interface SlashCommandInteraction<Params> extends ChatInputCommandInteraction {
  params: Params;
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

const readOption = (options: DiscordCommandOptions, name: string, type: number): unknown => {
  const reader = optionReaders[type];
  return reader === undefined ? options.get(name)?.value : reader(options, name);
};

export function getTypedInteraction<Params>(
  command: SlashCommandBuilder<Params>,
  interaction: ChatInputCommandInteraction,
): SlashCommandInteraction<Params> {
  const options: DiscordCommandOptions = interaction.options;
  const params = command.params.reduce(
    (acc, { name, type }) => {
      acc[name] = readOption(options, name, type);
      return acc;
    },
    {} as Record<string, unknown>,
  );

  (interaction as SlashCommandInteraction<Params>).params = params as Params;
  return interaction as SlashCommandInteraction<Params>;
}

export { ApplicationCommandOptionType };
