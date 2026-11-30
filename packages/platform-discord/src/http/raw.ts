import * as dfx from "dfx/types";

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

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const optionalField = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });

export const optionalStringField = (record: object, field: string): string | undefined => {
  const found = (record as Record<string, unknown>)[field];
  return typeof found === "string" ? found : undefined;
};

export const isRawInteraction = (value: unknown): value is RawDiscordInteraction =>
  isRecord(value) &&
  typeof value["id"] === "string" &&
  typeof value["application_id"] === "string" &&
  typeof value["type"] === "number" &&
  typeof value["token"] === "string";

export const parseRawInteraction = (body: string): RawDiscordInteraction | undefined => {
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
