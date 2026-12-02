// fallow-ignore-file unused-class-member -- public REST interaction surface
import * as Ix from "dfx/Helpers/interactions";
import * as dfx from "dfx/types";
import { MessageFlags } from "dfx/types";
import { Effect, Option, Predicate, Ref } from "effect";
import type { InteractionsClientShape } from "../client/core";
import { DiscordMessageError } from "../errors";
import {
  DiscordInteractionKind,
  type DiscordChannel,
  type DiscordInteraction,
  type DiscordInteractionKind as DiscordInteractionKindValue,
  type DiscordMember,
  type DiscordUser,
} from "../model";
import { type DiscordPayload, type DiscordRestShape } from "../rest";
import {
  DeferStep,
  EditStep,
  ModalStep,
  SendStep,
  deferStep,
  editStep,
  interactionAck,
  modalStep,
  sendStep,
  type InteractionAck,
  type InteractionMode,
} from "./ack";
import {
  InteractionResponseType,
  type DiscordInteractionResponse,
  type RawDiscordInteraction,
} from "./raw";
import { optionalField } from "../wire/optional";

const kindFromRaw = (raw: RawDiscordInteraction): DiscordInteractionKindValue => {
  const name = typeof raw.data?.name === "string" ? raw.data.name : "";
  const customId = typeof raw.data?.custom_id === "string" ? raw.data.custom_id : "";
  if (raw.type === dfx.InteractionTypes.APPLICATION_COMMAND) {
    return DiscordInteractionKind.Command({ name });
  }
  if (raw.type === dfx.InteractionTypes.APPLICATION_COMMAND_AUTOCOMPLETE) {
    return DiscordInteractionKind.Autocomplete({ name });
  }
  if (raw.type === dfx.InteractionTypes.MODAL_SUBMIT) {
    return DiscordInteractionKind.Modal({ customId });
  }
  if (raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT) {
    const componentType = Number(raw.data?.component_type);
    if (componentType === dfx.MessageComponentTypes.BUTTON) {
      return DiscordInteractionKind.Button({ customId });
    }
    if (SELECT_TYPES.has(componentType)) return DiscordInteractionKind.Select({ customId });
  }
  return DiscordInteractionKind.Unknown();
};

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

const componentEntries = (
  components: ReadonlyArray<RawComponent>,
): ReadonlyArray<readonly [string, RawComponent]> =>
  components.flatMap((component) => {
    const own: ReadonlyArray<readonly [string, RawComponent]> =
      component.custom_id === undefined ? [] : [[component.custom_id, component]];
    const nested = component.component === undefined ? [] : componentEntries([component.component]);
    const children =
      component.components === undefined ? [] : componentEntries(component.components);
    return [...own, ...nested, ...children];
  });

const componentMap = (root: ReadonlyArray<RawComponent>): Map<string, RawComponent> =>
  new Map(componentEntries(root));

type MapOf<T> = Map<string, T>;

const mapOfIds = (
  ids: ReadonlyArray<string>,
  values: Record<string, unknown> | undefined,
): Map<string, unknown> =>
  new Map(ids.map((id): readonly [string, unknown] => [id, values?.[id] ?? { id }]));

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

  getUser(name: string): import("../model").DiscordUser | null {
    return this.#resolvedValue(name, "users") as import("../model").DiscordUser | null;
  }

  getChannel(name: string): import("../model").DiscordChannel | null {
    return this.#resolvedValue(name, "channels") as import("../model").DiscordChannel | null;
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

  getAttachment(name: string): import("../model").DiscordAttachment | null {
    return this.#resolvedValue(name, "attachments") as import("../model").DiscordAttachment | null;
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
    code: "discord/message",
    repair: "Check the interaction state and retry; inline responses cannot upload files.",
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
    code: "discord/message-rest",
    repair: "Check the interaction token and whether the initial callback was already used.",
  });

export interface RestInteractionOptions {
  readonly raw: RawDiscordInteraction;
  readonly client: InteractionsClientShape;
  readonly rest: DiscordRestShape;
  readonly mode: InteractionMode;
  readonly respond: (response: DiscordInteractionResponse) => Effect.Effect<void>;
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
  const resource = Predicate.isObject(root.resource) ? root.resource : undefined;
  const nested =
    resource !== undefined && Predicate.isObject(resource["message"])
      ? resource["message"]
      : undefined;
  return { ...root, ...resource, ...nested };
};

const hasFiles = (payload: DiscordPayload): boolean =>
  payload.files !== undefined && payload.files.length > 0;

const inlineFilesError = (): Effect.Effect<never, DiscordMessageError> =>
  Effect.fail(
    messageError("HTTP interaction responses cannot upload files inline; use deferred mode"),
  );

const modalBody = (modal: unknown): unknown => {
  if (!Predicate.isObject(modal)) return modal;
  const toJSON = modal["toJSON"];
  return typeof toJSON === "function" ? toJSON.call(modal) : modal;
};

/**
 * A Discord interaction over a raw HTTP payload.
 *
 * The renderer's host only needs the members this class exposes; passing it to
 * `DiscordGatewayClient.handleInteraction` makes the gateway and HTTP paths share
 * the same component/session code.
 *
 * Acknowledgment is a {@link Ref}. Building `reply` or `showModal` does not
 * claim the interaction; the claim happens when the effect runs, so the same
 * effect can be shared, retried, and raced without sending two callbacks.
 */
export class RestInteraction implements DiscordInteraction {
  readonly kind: DiscordInteractionKindValue;
  readonly #raw: RawDiscordInteraction;
  readonly #client: InteractionsClientShape;
  readonly #rest: DiscordRestShape;
  #mode: InteractionMode;
  #respond: (response: DiscordInteractionResponse) => Effect.Effect<void>;
  readonly #message: RestMessage | undefined;
  readonly #ack: Ref.Ref<InteractionAck>;

  constructor(options: RestInteractionOptions) {
    this.#raw = options.raw;
    this.kind = kindFromRaw(options.raw);
    this.#client = options.client;
    this.#rest = options.rest;
    this.#mode = options.mode;
    this.#respond = options.respond;
    this.#ack = Ref.makeUnsafe(
      interactionAck({
        initialResponseSent: options.initialResponseSent === true,
        mode: options.mode,
      }),
    );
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

  get client(): InteractionsClientShape {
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
    return Ref.getUnsafe(this.#ack).replied;
  }

  get deferred(): boolean {
    return Ref.getUnsafe(this.#ack).deferred;
  }

  get fields(): RestModalFields {
    return new RestModalFields(this.#raw.data ?? {});
  }

  /**
   * Switches to deferred mode after the HTTP handler already returned the
   * initial callback.
   *
   * The first-frame budget uses this when a component is slow: the callback
   * becomes a deferred ack, every later send goes through REST, and a late
   * inline response is suppressed. A modal cannot be deferred and will fail
   * with the usual "already acknowledged" error.
   */
  deferAfterTimeout(): Effect.Effect<void> {
    this.#mode = "deferred";
    this.#respond = () => Effect.void;
    return Ref.set(this.#ack, {
      responded: true,
      replied: false,
      deferred: true,
      modal: false,
    });
  }

  get options(): RestOptions {
    return new RestOptions(this.#raw.data ?? {});
  }

  isButton(): boolean {
    return DiscordInteractionKind.$is("Button")(this.kind);
  }

  isStringSelectMenu(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT &&
      Number(this.#raw.data?.component_type) === dfx.MessageComponentTypes.STRING_SELECT
    );
  }

  isAnySelectMenu(): boolean {
    return DiscordInteractionKind.$is("Select")(this.kind);
  }

  isModalSubmit(): boolean {
    return DiscordInteractionKind.$is("Modal")(this.kind);
  }

  isChatInputCommand(): boolean {
    return DiscordInteractionKind.$is("Command")(this.kind);
  }

  isAutocomplete(): boolean {
    return DiscordInteractionKind.$is("Autocomplete")(this.kind);
  }

  isRepliable(): boolean {
    return (
      this.#raw.type === dfx.InteractionTypes.APPLICATION_COMMAND ||
      this.#raw.type === dfx.InteractionTypes.MESSAGE_COMPONENT ||
      this.#raw.type === dfx.InteractionTypes.MODAL_SUBMIT
    );
  }

  #callback(
    body: unknown,
    operation: string,
    withResponse = false,
  ): Effect.Effect<unknown, DiscordMessageError> {
    return this.#rest
      .createInteractionResponse(this.id, this.token, body, withResponse)
      .pipe(Effect.mapError((cause) => restError(operation, cause)));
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

  #editMessage(
    payload: DiscordPayload,
    messageId: string,
  ): Effect.Effect<RestMessage, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      const step = yield* Ref.modify(this.#ack, (ack) =>
        editStep(ack, this.#mode, hasFiles(payload)),
      );
      return yield* EditStep.$match(step, {
        Modal: () => Effect.succeed(this.#edited(messageId)),
        Gateway: () =>
          this.#callback(
            { type: InteractionResponseType.updateMessage, data: payload },
            "createInteractionResponse",
            true,
          ).pipe(Effect.map((body) => this.#message ?? this.#adopt(body))),
        RejectFiles: () => inlineFilesError(),
        Inline: () =>
          this.#respond({ type: InteractionResponseType.updateMessage, data: payload }).pipe(
            Effect.as(this.#edited(messageId)),
          ),
        Rest: () => this.#editViaRest(payload, messageId),
      });
    });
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
    return Effect.gen({ self: this }, function* () {
      const message = this.#message;
      const step = yield* Ref.modify(this.#ack, (ack) =>
        sendStep(ack, {
          mode: this.#mode,
          hasFiles: hasFiles(payload),
          hasMessage: message !== undefined,
          messageId: message?.id ?? "",
          forceReply,
        }),
      );
      return yield* SendStep.$match(step, {
        Gateway: (step) =>
          this.#callback(
            { type: step.responseType, data: payload },
            "createInteractionResponse",
            true,
          ).pipe(Effect.map((body) => this.#message ?? this.#adopt(body))),
        RejectFiles: () => inlineFilesError(),
        Inline: (step) =>
          this.#respond({ type: step.responseType, data: payload }).pipe(
            Effect.as(
              this.#message ??
                this.#adopt({
                  id: "",
                  channel_id: this.#raw.channel_id,
                  ...(payload.flags == null ? {} : { flags: payload.flags }),
                }),
            ),
          ),
        DeferredOriginal: () =>
          this.#rest.editOriginal(this.applicationId, this.token, payload).pipe(
            Effect.map((body) => this.#adopt(body)),
            Effect.mapError((cause) => restError("editOriginal", cause)),
          ),
        FollowUp: () => this.#followUp(payload),
        Edit: (step) => this.#editMessage(payload, step.messageId),
      });
    });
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
    return this.#followUp(payload);
  }

  get deferUpdate(): Effect.Effect<void, DiscordMessageError> {
    return this.#defer(InteractionResponseType.deferredUpdate, "deferUpdate");
  }

  get deferReply(): Effect.Effect<void, DiscordMessageError> {
    return this.#defer(InteractionResponseType.deferredChannelMessage, "deferReply");
  }

  #defer(responseType: number, operation: string): Effect.Effect<void, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      const step = yield* Ref.modify(this.#ack, (ack) => deferStep(ack, this.#mode, responseType));
      yield* DeferStep.$match(step, {
        Recorded: () => Effect.void,
        Gateway: (step) =>
          this.#callback({ type: step.responseType }, operation).pipe(Effect.asVoid),
        Inline: (step) => this.#respond({ type: step.responseType }),
      });
    });
  }

  showModal(modal: unknown): Effect.Effect<void, DiscordMessageError> {
    return Effect.gen({ self: this }, function* () {
      const step = yield* Ref.modify(this.#ack, (ack) => modalStep(ack, this.#mode));
      const data = modalBody(modal);
      yield* ModalStep.$match(step, {
        Rejected: () =>
          Effect.fail(messageError("An interaction cannot show a modal after it was acknowledged")),
        Gateway: () =>
          this.#callback({ type: InteractionResponseType.modal, data }, "modal").pipe(
            Effect.asVoid,
          ),
        Inline: () => this.#respond({ type: InteractionResponseType.modal, data }),
      });
    });
  }
}
