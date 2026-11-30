// fallow-ignore-file unused-class-member -- public REST interaction surface
import * as Ix from "dfx/Helpers/interactions";
import * as dfx from "dfx/types";
import { MessageFlags } from "dfx/types";
import { Cause, Effect, Exit, Option } from "effect";
import type { InteractionsClient } from "./core";
import { DiscordMessageError } from "./errors";
import type { DiscordChannel, DiscordInteraction, DiscordMember, DiscordUser } from "./model";
import { DiscordRest, type DiscordPayload, type DiscordRestShape } from "./rest";

/** Discord interaction callback types used by the HTTP adapter. */
export const InteractionResponseType = {
  pong: dfx.InteractionCallbackTypes.PONG,
  channelMessage: dfx.InteractionCallbackTypes.CHANNEL_MESSAGE_WITH_SOURCE,
  deferredChannelMessage: dfx.InteractionCallbackTypes.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
  deferredUpdate: dfx.InteractionCallbackTypes.DEFERRED_UPDATE_MESSAGE,
  updateMessage: dfx.InteractionCallbackTypes.UPDATE_MESSAGE,
  autocomplete: dfx.InteractionCallbackTypes.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
  modal: dfx.InteractionCallbackTypes.MODAL,
} as const;

export interface DiscordInteractionResponse {
  readonly type: number;
  readonly data?: unknown;
}

/** The raw JSON Discord POSTs to an interactions endpoint. */
export interface RawDiscordInteraction {
  readonly id: string;
  readonly application_id: string;
  readonly type: number;
  readonly token: string;
  readonly data?: any;
  readonly message?: any;
  readonly channel_id?: string | undefined;
  readonly guild_id?: string | undefined;
  readonly member?: any;
  readonly user?: any;
  readonly app_permissions?: string | undefined;
  readonly locale?: string | undefined;
  readonly guild_locale?: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const optionalField = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });

const optionalStringField = (record: object, field: string): string | undefined => {
  const found = (record as Record<string, unknown>)[field];
  return typeof found === "string" ? found : undefined;
};

const isRawInteraction = (value: unknown): value is RawDiscordInteraction =>
  isRecord(value) &&
  typeof value["id"] === "string" &&
  typeof value["application_id"] === "string" &&
  typeof value["type"] === "number" &&
  typeof value["token"] === "string";

const parseRawInteraction = (body: string): RawDiscordInteraction | undefined => {
  try {
    const value: unknown = JSON.parse(body);
    if (!isRawInteraction(value)) return undefined;
    return {
      id: value.id,
      application_id: value.application_id,
      type: value.type,
      token: value.token,
      ...optionalField("data", value.data),
      ...optionalField("message", value.message),
      ...optionalField("channel_id", optionalStringField(value, "channel_id")),
      ...optionalField("guild_id", optionalStringField(value, "guild_id")),
      ...optionalField("member", value.member),
      ...optionalField("user", value.user),
      ...optionalField("app_permissions", optionalStringField(value, "app_permissions")),
      ...optionalField("locale", optionalStringField(value, "locale")),
      ...optionalField("guild_locale", optionalStringField(value, "guild_locale")),
    };
  } catch {
    return undefined;
  }
};

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  if (hex.length % 2 !== 0) throw new Error("Invalid hex string");
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let index = 0; index < out.length; index++) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
};

/**
 * Ed25519 verification for Discord's interaction headers.
 *
 * Uses WebCrypto, so it runs unchanged on Node and Workers. Pass a `verify`
 * override if the runtime lacks Ed25519 in `crypto.subtle`.
 */
interface SubtleLike {
  importKey(
    format: "raw",
    keyData: Uint8Array<ArrayBuffer>,
    algorithm: { readonly name: string },
    extractable: boolean,
    keyUsages: ReadonlyArray<string>,
  ): Promise<unknown>;
  verify(
    algorithm: { readonly name: string },
    key: unknown,
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<boolean>;
}

const webCrypto = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto;

export const verifyDiscordSignature = (options: {
  readonly publicKey: string;
  readonly signature: string;
  readonly timestamp: string;
  readonly body: string;
}): Effect.Effect<boolean> =>
  Effect.suspend(() => {
    const subtle = webCrypto?.subtle;
    if (subtle === undefined) return Effect.succeed(false);
    return Effect.tryPromise({
      try: async () => {
        const key = await subtle.importKey(
          "raw",
          hexToBytes(options.publicKey),
          { name: "Ed25519" },
          false,
          ["verify"],
        );
        return await subtle.verify(
          { name: "Ed25519" },
          key,
          hexToBytes(options.signature),
          new TextEncoder().encode(options.timestamp + options.body) as Uint8Array<ArrayBuffer>,
        );
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));
  });

const SELECT_TYPES = new Set<number>([
  dfx.MessageComponentTypes.STRING_SELECT,
  dfx.MessageComponentTypes.USER_SELECT,
  dfx.MessageComponentTypes.ROLE_SELECT,
  dfx.MessageComponentTypes.MENTIONABLE_SELECT,
  dfx.MessageComponentTypes.CHANNEL_SELECT,
]);
const EPHEMERAL_FLAG = MessageFlags.Ephemeral;

interface RawComponent {
  readonly type?: number;
  readonly custom_id?: string;
  readonly component?: RawComponent;
  readonly components?: ReadonlyArray<RawComponent>;
  readonly value?: unknown;
  readonly values?: ReadonlyArray<string>;
}

const componentMap = (root: ReadonlyArray<RawComponent>): MapOf<RawComponent> => {
  const out = new Map<string, RawComponent>();
  const visit = (components: ReadonlyArray<RawComponent>): void => {
    for (const component of components) {
      if (component.custom_id !== undefined) out.set(component.custom_id, component);
      if (component.component !== undefined) visit([component.component]);
      if (component.components !== undefined) visit(component.components);
    }
  };
  visit(root);
  return out;
};

type MapOf<T> = Map<string, T>;

const mapOfIds = <T>(
  ids: ReadonlyArray<string>,
  values: Record<string, T> | undefined,
): MapOf<T> => {
  const out = new Map<string, T>();
  for (const id of ids) out.set(id, values?.[id] ?? ({ id } as T));
  return out;
};

/** The modal fields a raw modal submit exposes. */
export class RestModalFields {
  readonly #data: {
    readonly components?: ReadonlyArray<RawComponent> | undefined;
    readonly resolved?: Record<string, unknown> | undefined;
  };
  readonly #fields: MapOf<RawComponent>;

  constructor(data: {
    readonly components?: ReadonlyArray<RawComponent> | undefined;
    readonly resolved?: Record<string, unknown> | undefined;
  }) {
    this.#data = data;
    this.#fields = componentMap(data.components ?? []);
  }

  #field(customId: string): RawComponent | undefined {
    return this.#fields.get(customId);
  }

  getTextInputValue(customId: string): string {
    const value = this.#field(customId)?.value;
    return typeof value === "string" ? value : "";
  }

  getStringSelectValues(customId: string): ReadonlyArray<string> {
    return this.#field(customId)?.values ?? [];
  }

  getSelectedUsers(customId: string, _required?: boolean): MapOf<unknown> {
    const ids = this.#field(customId)?.values ?? [];
    return mapOfIds(ids, this.#data.resolved?.["users"] as Record<string, unknown> | undefined);
  }

  getSelectedRoles(customId: string, _required?: boolean): MapOf<unknown> {
    const ids = this.#field(customId)?.values ?? [];
    return mapOfIds(ids, this.#data.resolved?.["roles"] as Record<string, unknown> | undefined);
  }

  getSelectedChannels(customId: string, _required?: boolean): MapOf<unknown> {
    const ids = this.#field(customId)?.values ?? [];
    return mapOfIds(ids, this.#data.resolved?.["channels"] as Record<string, unknown> | undefined);
  }

  getSelectedMentionables(customId: string): {
    users: MapOf<unknown>;
    members: MapOf<unknown>;
    roles: MapOf<unknown>;
  } {
    const ids = this.#field(customId)?.values ?? [];
    const users = this.#data.resolved?.["users"] as Record<string, unknown> | undefined;
    const members = this.#data.resolved?.["members"] as Record<string, unknown> | undefined;
    const roles = this.#data.resolved?.["roles"] as Record<string, unknown> | undefined;
    return {
      users: mapOfIds(
        ids.filter((id) => users?.[id] !== undefined),
        users,
      ),
      members: mapOfIds(
        ids.filter((id) => members?.[id] !== undefined),
        members,
      ),
      roles: mapOfIds(
        ids.filter((id) => roles?.[id] !== undefined),
        roles,
      ),
    };
  }

  getCheckbox(customId: string): boolean {
    return this.#field(customId)?.value === true;
  }

  getCheckboxGroup(customId: string): ReadonlyArray<string> {
    return this.#field(customId)?.values ?? [];
  }

  getRadioGroup(customId: string, _required?: boolean): string | null {
    const value = this.#field(customId)?.value;
    return typeof value === "string" ? value : null;
  }

  getUploadedFiles(customId: string, _required?: boolean): MapOf<unknown> {
    const ids = this.#field(customId)?.values ?? [];
    return mapOfIds(
      ids,
      this.#data.resolved?.["attachments"] as Record<string, unknown> | undefined,
    );
  }
}

type RawOption = dfx.APIApplicationCommandInteractionDataOption & { readonly value?: unknown };

/**
 * Command options from a raw command interaction, using dfx's option lens.
 * The method names match the interaction surface Arona's renderer uses.
 */
export class RestOptions {
  readonly #data: {
    readonly options?: ReadonlyArray<RawOption> | undefined;
    readonly resolved?: Record<string, unknown> | undefined;
  };

  constructor(data: {
    readonly options?: ReadonlyArray<RawOption> | undefined;
    readonly resolved?: Record<string, unknown> | undefined;
  }) {
    this.#data = data;
  }

  #asOptions(): {
    readonly options?: ReadonlyArray<dfx.APIApplicationCommandInteractionDataOption> | undefined;
  } {
    return this.#data;
  }

  get(name: string): RawOption | undefined {
    return Option.getOrUndefined(Ix.getOption(name)(this.#asOptions())) as RawOption | undefined;
  }

  getFocused(): RawOption | undefined {
    return Option.getOrUndefined(Ix.focusedOption(this.#asOptions())) as RawOption | undefined;
  }

  getString(name: string): string | null {
    const value = this.get(name)?.value;
    return typeof value === "string" ? value : null;
  }

  getInteger(name: string): number | null {
    const value = this.get(name)?.value;
    return typeof value === "number" ? value : null;
  }

  getNumber(name: string): number | null {
    return this.getInteger(name);
  }

  getBoolean(name: string): boolean | null {
    const value = this.get(name)?.value;
    return typeof value === "boolean" ? value : null;
  }

  #resolvedValue(name: string, collection: string): unknown {
    const id = this.getString(name);
    const values = this.#data.resolved?.[collection] as Record<string, unknown> | undefined;
    return id === null ? null : (values?.[id] ?? { id });
  }

  getUser(name: string): import("./model").DiscordUser | null {
    return this.#resolvedValue(name, "users") as import("./model").DiscordUser | null;
  }

  getChannel(name: string): import("./model").DiscordChannel | null {
    return this.#resolvedValue(name, "channels") as import("./model").DiscordChannel | null;
  }

  getRole(name: string): unknown {
    return this.#resolvedValue(name, "roles");
  }

  getMentionable(name: string): unknown {
    const id = this.getString(name);
    if (id === null) return null;
    for (const collection of ["users", "members", "roles"] as const) {
      const values = this.#data.resolved?.[collection] as Record<string, unknown> | undefined;
      const found = values?.[id];
      if (found !== undefined && found !== null) return found;
    }
    return { id };
  }

  getAttachment(name: string): import("./model").DiscordAttachment | null {
    return this.#resolvedValue(name, "attachments") as import("./model").DiscordAttachment | null;
  }

  getSubcommand(_required?: boolean): string | null {
    return (
      Ix.optionsWithNested(this.#asOptions()).find(
        (option) => option.type === dfx.ApplicationCommandOptionType.SUB_COMMAND,
      )?.name ?? null
    );
  }

  getSubcommandGroup(_required?: boolean): string | null {
    return (
      Ix.optionsWithNested(this.#asOptions()).find(
        (option) => option.type === dfx.ApplicationCommandOptionType.SUB_COMMAND_GROUP,
      )?.name ?? null
    );
  }
}

const messageError = (message: string): DiscordMessageError =>
  new DiscordMessageError({
    operation: "message",
    message,
    cause: new Error(message),
  });

/** One message on the platform, as the HTTP adapter can edit it. */
export class RestMessage {
  readonly id: string;
  readonly channelId: string;
  readonly guildId: string | undefined;
  readonly content: string;
  readonly author: { readonly id: string; readonly username: string; readonly bot?: boolean };
  readonly ephemeral: boolean;
  readonly client: unknown;
  readonly member: DiscordMember | undefined;
  readonly channel: DiscordChannel | undefined;
  readonly raw: unknown;
  readonly #edit: (payload: DiscordPayload) => Effect.Effect<RestMessage, DiscordMessageError>;
  readonly #reply:
    | ((payload: DiscordPayload) => Effect.Effect<RestMessage, DiscordMessageError>)
    | undefined;

  constructor(options: {
    readonly id: string;
    readonly channelId?: string | undefined;
    readonly guildId?: string | undefined;
    readonly content?: string | undefined;
    readonly author?:
      | { readonly id: string; readonly username: string; readonly bot?: boolean }
      | undefined;
    readonly ephemeral: boolean;
    readonly client?: unknown;
    readonly member?: DiscordMember | undefined;
    readonly channel?: DiscordChannel | undefined;
    readonly raw?: unknown;
    readonly edit: (payload: DiscordPayload) => Effect.Effect<RestMessage, DiscordMessageError>;
    readonly reply?:
      | ((payload: DiscordPayload) => Effect.Effect<RestMessage, DiscordMessageError>)
      | undefined;
  }) {
    this.id = options.id;
    this.channelId = options.channelId ?? "";
    this.guildId = options.guildId;
    this.content = options.content ?? "";
    this.author = options.author ?? { id: "", username: "" };
    this.ephemeral = options.ephemeral;
    this.client = options.client;
    this.member = options.member;
    this.channel = options.channel;
    this.raw = options.raw;
    this.#edit = options.edit;
    this.#reply = options.reply;
  }

  edit(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#edit(payload);
  }

  reply(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#reply?.(payload) ?? Effect.fail(messageError("This message cannot reply"));
  }
}

const restError = (operation: string, cause: unknown): DiscordMessageError =>
  new DiscordMessageError({
    operation,
    message: `Discord ${operation} failed`,
    cause,
  });

export interface RestInteractionOptions {
  readonly raw: RawDiscordInteraction;
  readonly client: InteractionsClient;
  readonly rest: DiscordRestShape;
  readonly mode: "inline" | "deferred" | "gateway";
  readonly respond: (response: DiscordInteractionResponse) => void;
  /** `true` when the HTTP handler already returned the initial response. */
  readonly initialResponseSent?: boolean | undefined;
}

interface MessageRecord {
  readonly id?: string | undefined;
  readonly channel_id?: string | undefined;
  readonly guild_id?: string | undefined;
  readonly flags?: number | undefined;
  readonly content?: string | undefined;
  readonly author?:
    | { readonly id?: string; readonly username?: string; readonly bot?: boolean }
    | undefined;
  readonly resource?: unknown;
}

type EditMessage = (payload: DiscordPayload) => Effect.Effect<RestMessage, DiscordMessageError>;
type ReplyMessage = EditMessage;

const messageAuthor = (
  author: MessageRecord["author"],
): { readonly id: string; readonly username: string; readonly bot?: boolean } => ({
  id: author?.id ?? "",
  username: author?.username ?? "",
  ...optionalField("bot", author?.bot),
});

const isEphemeralFlags = (flags: number | undefined): boolean =>
  (Number(flags ?? 0) & EPHEMERAL_FLAG) !== 0;

const toRestMessage = (
  record: MessageRecord,
  defaults: {
    readonly channelId?: string | undefined;
    readonly guildId?: string | undefined;
    readonly client?: unknown;
  },
  edit: EditMessage,
  reply: ReplyMessage,
): RestMessage =>
  new RestMessage({
    id: String(record.id ?? ""),
    channelId: record.channel_id ?? defaults.channelId,
    guildId: record.guild_id ?? defaults.guildId,
    content: record.content ?? "",
    author: messageAuthor(record.author),
    ephemeral: isEphemeralFlags(record.flags),
    ...(defaults.client === undefined ? {} : { client: defaults.client }),
    edit,
    reply,
  });

const adoptedMessageRecord = (body: unknown): MessageRecord => {
  const root = (body ?? {}) as MessageRecord;
  const resource = isRecord(root.resource) ? root.resource : undefined;
  const nested =
    resource !== undefined && isRecord(resource["message"]) ? resource["message"] : undefined;
  return { ...root, ...resource, ...nested };
};

/**
 * A Discord interaction over a raw HTTP payload.
 *
 * The renderer's host only needs the members this class exposes; passing it to
 * `DiscordGatewayClient.handleInteraction` makes the gateway and HTTP paths share
 * the same component/session code.
 */
export class RestInteraction implements DiscordInteraction {
  readonly #raw: RawDiscordInteraction;
  readonly #client: InteractionsClient;
  readonly #rest: DiscordRestShape;
  readonly #mode: "inline" | "deferred" | "gateway";
  readonly #respond: (response: DiscordInteractionResponse) => void;
  readonly #message: RestMessage | undefined;
  #responded: boolean;
  #replied = false;
  #deferred: boolean;
  #modal = false;

  constructor(options: RestInteractionOptions) {
    this.#raw = options.raw;
    this.#client = options.client;
    this.#rest = options.rest;
    this.#mode = options.mode;
    this.#respond = options.respond;
    this.#responded = options.initialResponseSent === true;
    this.#deferred = this.#responded && options.mode === "deferred";
    this.#message = this.#messageFromRaw(options.raw);
  }

  #messageFromRaw(raw: RawDiscordInteraction): RestMessage | undefined {
    const message = raw.message as MessageRecord | undefined;
    if (message === undefined) return undefined;
    const messageId = String(message.id ?? "");
    return toRestMessage(
      message,
      { channelId: raw.channel_id, guildId: raw.guild_id, client: this.#client },
      (payload) => this.#editMessage(payload, messageId),
      (payload) =>
        this.#rest.createMessage(message.channel_id ?? raw.channel_id ?? "", payload).pipe(
          Effect.map((created) => this.#adopt(created)),
          Effect.mapError((cause) => restError("createMessage", cause)),
        ),
    );
  }

  get raw(): RawDiscordInteraction {
    return this.#raw;
  }

  get id(): string {
    return this.#raw.id;
  }

  get type(): number {
    return this.#raw.type;
  }

  get data(): Record<string, any> | undefined {
    return this.#raw.data;
  }

  get applicationId(): string {
    return this.#raw.application_id;
  }

  get token(): string {
    return this.#raw.token;
  }

  get client(): InteractionsClient {
    return this.#client;
  }

  get guildId(): string | undefined {
    return this.#raw.guild_id;
  }

  get channelId(): string | undefined {
    return this.#raw.channel_id;
  }

  get user(): DiscordUser | undefined {
    return (this.#raw.member?.user ?? this.#raw.user) as DiscordUser | undefined;
  }

  get member(): DiscordMember | undefined {
    return this.#raw.member as DiscordMember | undefined;
  }

  get commandName(): string | undefined {
    return this.#raw.type === dfx.InteractionTypes.APPLICATION_COMMAND
      ? this.#raw.data?.name
      : undefined;
  }

  get customId(): string | undefined {
    return this.#raw.data?.custom_id;
  }

  get values(): ReadonlyArray<string> {
    return this.#raw.data?.values ?? [];
  }

  get message(): RestMessage | undefined {
    return this.#message;
  }

  get replied(): boolean {
    return this.#replied;
  }

  get deferred(): boolean {
    return this.#deferred;
  }

  get fields(): RestModalFields {
    return new RestModalFields(this.#raw.data ?? {});
  }

  get options(): RestOptions {
    return new RestOptions(this.#raw.data ?? {});
  }

  isButton(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT &&
      this.#raw.data?.component_type === dfx.MessageComponentTypes.BUTTON
    );
  }

  isStringSelectMenu(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT &&
      Number(this.#raw.data?.component_type) === dfx.MessageComponentTypes.STRING_SELECT
    );
  }

  isAnySelectMenu(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT &&
      SELECT_TYPES.has(Number(this.#raw.data?.component_type)) &&
      this.#raw.data?.component_type !== dfx.MessageComponentTypes.BUTTON
    );
  }

  isModalSubmit(): boolean {
    return this.#raw.type === dfx.InteractionTypes.MODAL_SUBMIT;
  }

  isChatInputCommand(): boolean {
    return this.#raw.type === dfx.InteractionTypes.APPLICATION_COMMAND;
  }

  isAutocomplete(): boolean {
    return this.#raw.type === dfx.InteractionTypes.APPLICATION_COMMAND_AUTOCOMPLETE;
  }

  isRepliable(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.APPLICATION_COMMAND ||
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT ||
      this.#raw.type === dfx.InteractionTypes.MODAL_SUBMIT
    );
  }

  #buffer(response: DiscordInteractionResponse): Effect.Effect<boolean> {
    return Effect.sync(() => {
      if (this.#responded) return false;
      this.#responded = true;
      this.#respond(response);
      return true;
    });
  }

  #adopt(body: unknown): RestMessage {
    const record = adoptedMessageRecord(body);
    const messageId = String(record.id ?? "");
    return toRestMessage(
      record,
      { channelId: this.#raw.channel_id, guildId: this.#raw.guild_id },
      (payload) => this.#editMessage(payload, messageId),
      (payload) =>
        this.#rest.createMessage(record.channel_id ?? this.#raw.channel_id ?? "", payload).pipe(
          Effect.map((message) => this.#adopt(message)),
          Effect.mapError((cause) => restError("createMessage", cause)),
        ),
    );
  }

  #edited(messageId: string): RestMessage {
    return this.#message ?? this.#adopt({ id: messageId });
  }

  #editGateway(
    payload: DiscordPayload,
  ): Effect.Effect<RestMessage, DiscordMessageError> | undefined {
    if (this.#mode !== "gateway" || this.#responded) return undefined;
    this.#replied = true;
    return this.#rest
      .createInteractionResponse(
        this.id,
        this.token,
        { type: InteractionResponseType.updateMessage, data: payload },
        true,
      )
      .pipe(
        Effect.map((body) => this.#message ?? this.#adopt(body)),
        Effect.mapError((cause) => restError("createInteractionResponse", cause)),
      );
  }

  #editInline(
    payload: DiscordPayload,
    messageId: string,
  ): Effect.Effect<RestMessage, DiscordMessageError> | undefined {
    if (this.#mode !== "inline") return undefined;
    if (payload.files !== undefined && payload.files.length > 0) {
      return messageError(
        "HTTP interaction responses cannot upload files inline; use deferred mode",
      );
    }
    if (this.#responded) return undefined;
    this.#replied = true;
    return this.#buffer({ type: InteractionResponseType.updateMessage, data: payload }).pipe(
      Effect.as(this.#edited(messageId)),
    );
  }

  #editViaRest(
    payload: DiscordPayload,
    messageId: string,
  ): Effect.Effect<RestMessage, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      if (this.#message?.ephemeral === true) {
        const body = yield* this.#rest
          .editOriginal(this.applicationId, this.token, payload)
          .pipe(Effect.mapError((cause) => restError("editOriginal", cause)));
        return this.#adopt(body);
      }
      if (this.#message?.channelId !== undefined && messageId !== "") {
        const body = yield* this.#rest
          .editChannelMessage(this.#message.channelId, messageId, payload)
          .pipe(Effect.mapError((cause) => restError("editChannelMessage", cause)));
        return this.#adopt(body);
      }
      const body = yield* this.#rest
        .editOriginal(this.applicationId, this.token, payload)
        .pipe(Effect.mapError((cause) => restError("editOriginal", cause)));
      return this.#adopt(body);
    });
  }

  #editMessage(
    payload: DiscordPayload,
    messageId: string,
  ): Effect.Effect<RestMessage, DiscordMessageError> {
    if (this.#modal) {
      // A modal is the interaction response; the message edit happens after submit.
      return Effect.succeed(this.#edited(messageId));
    }
    return (
      this.#editGateway(payload) ??
      this.#editInline(payload, messageId) ??
      this.#editViaRest(payload, messageId)
    );
  }

  #responseType(forceReply: boolean): number {
    return forceReply || this.#message === undefined
      ? InteractionResponseType.channelMessage
      : InteractionResponseType.updateMessage;
  }

  #sendGateway(
    payload: DiscordPayload,
    forceReply: boolean,
  ): Effect.Effect<RestMessage, DiscordMessageError> | undefined {
    if (this.#mode !== "gateway" || this.#responded) return undefined;
    this.#replied = true;
    return this.#rest
      .createInteractionResponse(
        this.id,
        this.token,
        { type: this.#responseType(forceReply), data: payload },
        true,
      )
      .pipe(
        Effect.map((body) => this.#message ?? this.#adopt(body)),
        Effect.mapError((cause) => restError("createInteractionResponse", cause)),
      );
  }

  #sendInline(
    payload: DiscordPayload,
    forceReply: boolean,
  ): Effect.Effect<RestMessage, DiscordMessageError> | undefined {
    if (this.#mode !== "inline") return undefined;
    if (payload.files !== undefined && payload.files.length > 0) {
      return messageError(
        "HTTP interaction responses cannot upload files inline; use deferred mode",
      );
    }
    if (this.#responded) return undefined;
    this.#replied = true;
    return this.#buffer({ type: this.#responseType(forceReply), data: payload }).pipe(
      Effect.as(
        this.#message ??
          this.#adopt({ id: "", channel_id: this.#raw.channel_id, flags: payload.flags }),
      ),
    );
  }

  #sendDeferred(
    payload: DiscordPayload,
  ): Effect.Effect<RestMessage, DiscordMessageError> | undefined {
    if (this.#mode !== "deferred" || this.#message !== undefined) return undefined;
    return this.#rest.editOriginal(this.applicationId, this.token, payload).pipe(
      Effect.map((body) => this.#adopt(body)),
      Effect.mapError((cause) => restError("editOriginal", cause)),
    );
  }

  #followUp(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#rest.followUp(this.applicationId, this.token, payload).pipe(
      Effect.map((body) => this.#adopt(body)),
      Effect.mapError((cause) => restError("followUp", cause)),
    );
  }

  #sendFirst(
    payload: DiscordPayload,
    forceReply = false,
  ): Effect.Effect<RestMessage, DiscordMessageError> {
    return (
      this.#sendGateway(payload, forceReply) ??
      this.#sendInline(payload, forceReply) ??
      this.#sendDeferred(payload) ??
      (this.#message === undefined
        ? this.#followUp(payload)
        : this.#editMessage(payload, this.#message.id))
    );
  }

  send(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#sendFirst(payload);
  }

  reply(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#sendFirst(payload, true);
  }

  editReply(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#message === undefined
      ? this.#sendFirst(payload)
      : this.#editMessage(payload, this.#message.id);
  }

  update(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.editReply(payload);
  }

  edit(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.editReply(payload);
  }

  followUp(payload: DiscordPayload): Effect.Effect<RestMessage, DiscordMessageError> {
    return this.#rest.followUp(this.applicationId, this.token, payload).pipe(
      Effect.map((body) => this.#adopt(body)),
      Effect.mapError((cause) => restError("followUp", cause)),
    );
  }

  readonly deferUpdate: Effect.Effect<void, DiscordMessageError> = Effect.gen(
    { self: this },
    function* () {
      this.#deferred = true;
      if (this.#mode === "gateway" && !this.#responded) {
        this.#responded = true;
        yield* this.#rest
          .createInteractionResponse(this.id, this.token, {
            type: InteractionResponseType.deferredUpdate,
          })
          .pipe(Effect.mapError((cause) => restError("deferUpdate", cause)));
      } else if (this.#mode === "inline" && !this.#responded) {
        yield* this.#buffer({ type: InteractionResponseType.deferredUpdate });
      }
    },
  );

  readonly deferReply: Effect.Effect<void, DiscordMessageError> = Effect.gen(
    { self: this },
    function* () {
      this.#deferred = true;
      if (this.#mode === "gateway" && !this.#responded) {
        this.#responded = true;
        yield* this.#rest
          .createInteractionResponse(this.id, this.token, {
            type: InteractionResponseType.deferredChannelMessage,
          })
          .pipe(Effect.mapError((cause) => restError("deferReply", cause)));
      } else if (this.#mode === "inline" && !this.#responded) {
        yield* this.#buffer({ type: InteractionResponseType.deferredChannelMessage });
      }
    },
  );

  showModal(modal: unknown): Effect.Effect<void, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      if (this.#mode === "deferred" || this.#responded) {
        return yield* messageError("An interaction cannot show a modal after it was acknowledged");
      }
      this.#modal = true;
      this.#replied = true;
      const data =
        typeof modal === "object" && modal !== null && "toJSON" in modal
          ? (modal as { toJSON(): unknown }).toJSON()
          : modal;
      if (this.#mode === "gateway") {
        this.#responded = true;
        yield* this.#rest
          .createInteractionResponse(this.id, this.token, {
            type: InteractionResponseType.modal,
            data,
          })
          .pipe(Effect.mapError((cause) => restError("modal", cause)));
      } else {
        yield* this.#buffer({ type: InteractionResponseType.modal, data });
      }
    });
  }
}

/** The public HTTP handler options. */
export interface DiscordInteractionsHandlerOptions {
  readonly client: InteractionsClient;
  /** The application's Ed25519 public key, hex. */
  readonly publicKey: string;
  /**
   * Override signature verification on runtimes without Node's `crypto`,
   * such as a WebCrypto-based Cloudflare adapter.
   */
  readonly verify?:
    | ((options: {
        readonly publicKey: string;
        readonly signature: string;
        readonly timestamp: string;
        readonly body: string;
      }) => Effect.Effect<boolean>)
    | undefined;
  /**
   * Acknowledge first and process in the background. This supports slow work
   * but cannot open modals: a modal must be the initial response.
   */
  readonly defer?: boolean | undefined;
  /**
   * Registers background work with the host runtime, such as Cloudflare's
   * `ctx.waitUntil` or a serverless request scope. Without it the work is
   * forked on the handler's runtime.
   */
  readonly background?: ((work: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  /** Handles autocomplete interactions; return the suggested choices. */
  readonly autocomplete?: (
    interaction: RestInteraction,
  ) => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly value: string | number }>>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const defaultResponse = (raw: RawDiscordInteraction): DiscordInteractionResponse =>
  raw.type === 2
    ? {
        type: InteractionResponseType.channelMessage,
        data: { content: "This command did not produce a response.", flags: EPHEMERAL_FLAG },
      }
    : raw.type === 4
      ? { type: InteractionResponseType.autocomplete, data: { choices: [] } }
      : { type: InteractionResponseType.deferredUpdate };

type RequestErrorHandler = (error: unknown) => void;

const requestErrorHandler = (options: DiscordInteractionsHandlerOptions): RequestErrorHandler =>
  options.onError ?? ((error) => console.error(error));

const autocompleteResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "inline",
      respond: () => {},
    });
    if (options.autocomplete === undefined) {
      return json({ type: InteractionResponseType.autocomplete, data: { choices: [] } });
    }
    const choices = yield* options.autocomplete(interaction).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onError(Cause.squash(cause));
          return [];
        }),
      ),
    );
    return json({ type: InteractionResponseType.autocomplete, data: { choices } });
  });

const deferredResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const ack: DiscordInteractionResponse = {
      type:
        raw.type === dfx.InteractionTypes.APPLICATION_COMMAND
          ? InteractionResponseType.deferredChannelMessage
          : InteractionResponseType.deferredUpdate,
    };
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "deferred",
      respond: () => {},
      initialResponseSent: true,
    });
    const work = options.client.handleInteraction(interaction, { fresh: true }).pipe(
      Effect.ensuring(
        options.client.releaseSessionRoots.pipe(
          Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onError(Cause.squash(cause));
        }),
      ),
    );
    yield* options.background === undefined
      ? Effect.forkDetach(work).pipe(Effect.asVoid)
      : options.background(work);
    return json(ack);
  });

const inlineResponse = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    let response: DiscordInteractionResponse | undefined;
    const interaction = new RestInteraction({
      raw,
      client: options.client,
      rest,
      mode: "inline",
      respond: (next) => {
        response ??= next;
      },
    });

    const exit = yield* Effect.exit(
      options.client
        .handleInteraction(interaction, { fresh: true })
        .pipe(
          Effect.ensuring(
            options.client.releaseSessionRoots.pipe(
              Effect.catchCause((cause) => Effect.sync(() => onError(Cause.squash(cause)))),
            ),
          ),
        ),
    );

    if (Exit.isFailure(exit)) {
      onError(Cause.squash(exit.cause));
      response ??= {
        type: InteractionResponseType.channelMessage,
        data: { content: "This interaction failed. Please try again.", flags: EPHEMERAL_FLAG },
      };
    }

    return json(response ?? defaultResponse(raw));
  });

const readInteraction = (
  options: DiscordInteractionsHandlerOptions,
  request: Request,
): Effect.Effect<RawDiscordInteraction | Response> =>
  Effect.gen(function* () {
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    const body = yield* Effect.promise(() => request.text());
    const signature = request.headers.get("x-signature-ed25519") ?? "";
    const timestamp = request.headers.get("x-signature-timestamp") ?? "";
    const verifyRequest = options.verify ?? verifyDiscordSignature;
    const valid = yield* verifyRequest({
      publicKey: options.publicKey,
      signature,
      timestamp,
      body,
    });
    if (!valid) return new Response("invalid request signature", { status: 401 });

    const raw = parseRawInteraction(body);
    return raw ?? new Response("invalid JSON", { status: 400 });
  });

const routeInteraction = (
  options: DiscordInteractionsHandlerOptions,
  rest: DiscordRestShape,
  raw: RawDiscordInteraction,
  onError: RequestErrorHandler,
): Effect.Effect<Response> => {
  if (raw.type === dfx.InteractionTypes.PING) {
    return Effect.succeed(json({ type: InteractionResponseType.pong }));
  }
  if (raw.type === dfx.InteractionTypes.APPLICATION_COMMAND_AUTOCOMPLETE) {
    return autocompleteResponse(options, rest, raw, onError);
  }
  if (options.defer === true) {
    return deferredResponse(options, rest, raw, onError);
  }
  return inlineResponse(options, rest, raw, onError);
};

/**
 * A Fetch API handler for Discord's Interactions Endpoint URL.
 *
 * Inline mode processes before responding, so it can return modals and the
 * first message/update as the initial response. Deferred mode acknowledges
 * immediately and finishes through REST; use it for slow work and prefer an
 * interaction flow that does not open modals.
 */
export const createInteractionsHandler =
  (options: DiscordInteractionsHandlerOptions) =>
  (request: Request): Effect.Effect<Response, never, DiscordRest> =>
    Effect.gen(function* () {
      const rest = yield* DiscordRest;
      const raw = yield* readInteraction(options, request);
      if (raw instanceof Response) return raw;
      return yield* routeInteraction(options, rest, raw, requestErrorHandler(options));
    });
