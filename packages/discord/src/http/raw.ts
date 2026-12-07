import * as dfx from "@arona/transport-discord/types";
import { Option, Schema } from "effect";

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
const RawDiscordInteractionSchema = Schema.Struct({
  id: Schema.String,
  application_id: Schema.String,
  type: Schema.Int,
  token: Schema.String,
  data: Schema.optional(Schema.Any),
  message: Schema.optional(Schema.Any),
  channel_id: Schema.optional(Schema.String),
  guild_id: Schema.optional(Schema.String),
  member: Schema.optional(Schema.Any),
  user: Schema.optional(Schema.Any),
  app_permissions: Schema.optional(Schema.String),
  locale: Schema.optional(Schema.String),
  guild_locale: Schema.optional(Schema.String),
});

export type RawDiscordInteraction = typeof RawDiscordInteractionSchema.Type;

const RawDiscordInteractionJson = Schema.fromJsonString(RawDiscordInteractionSchema);

/** Validates one decoded interaction payload. */
export const isRawInteraction = (value: unknown): value is RawDiscordInteraction =>
  Option.isSome(Schema.decodeUnknownOption(RawDiscordInteractionSchema)(value));

/** Parses and validates the JSON body Discord POSTs to the endpoint. */
export const parseRawInteraction = (body: string): RawDiscordInteraction | undefined =>
  Option.getOrUndefined(Schema.decodeOption(RawDiscordInteractionJson)(body));
