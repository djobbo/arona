import { MessageFlags } from "dfx/types";
import { Effect, Option, Schema } from "effect";
import { DiscordMessageError } from "../errors";
import type { DiscordMember } from "../model";
import type { DiscordPayload, DiscordRestShape } from "../rest";
import { RestMessage } from "../http";

interface RawMessage {
  readonly id?: string | undefined;
  readonly channel_id?: string | undefined;
  readonly guild_id?: string | undefined;
  readonly content?: string | undefined;
  readonly author?:
    | {
        readonly id?: string | undefined;
        readonly username?: string | undefined;
        readonly bot?: boolean | undefined;
      }
    | undefined;
  readonly member?: unknown;
  readonly flags?: number | undefined;
}

const RawMessageSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  channel_id: Schema.optional(Schema.String),
  guild_id: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  author: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      username: Schema.optional(Schema.String),
      bot: Schema.optional(Schema.Boolean),
    }),
  ),
  member: Schema.optional(Schema.Unknown),
  flags: Schema.optional(Schema.Finite),
});

/** Validates a gateway payload before it is exposed as a message. */
const rawMessageOf = (value: unknown): RawMessage =>
  Option.getOrElse(Schema.decodeUnknownOption(RawMessageSchema)(value), () => ({}));

const error = (operation: string, cause: unknown): DiscordMessageError =>
  new DiscordMessageError({
    operation,
    message: `Discord ${operation} failed`,
    cause,
  });

const authorOf = (author: RawMessage["author"]) => ({
  id: author?.id ?? "",
  username: author?.username ?? "",
  ...(author?.bot === undefined ? {} : { bot: author.bot }),
});

const messageSummary = (raw: RawMessage) => ({
  id: raw.id ?? "",
  channelId: raw.channel_id ?? "",
  guildId: raw.guild_id,
  content: raw.content ?? "",
  author: authorOf(raw.author),
  ephemeral: (Number(raw.flags ?? 0) & MessageFlags.Ephemeral) !== 0,
  member: raw.member as DiscordMember | undefined,
});

type Adopt = (body: unknown) => GatewayMessage;

const channelOf = (
  raw: RawMessage,
  channelId: string,
  client: unknown,
  rest: DiscordRestShape,
  adopt: Adopt,
) => ({
  id: channelId,
  ...(raw.guild_id === undefined ? {} : { guildId: raw.guild_id }),
  client,
  send: (payload: unknown) =>
    rest.createMessage(channelId, payload as never).pipe(
      Effect.map(adopt),
      Effect.mapError((cause) => error("createMessage", cause)),
    ),
});

const editOf =
  (channelId: string, id: string, rest: DiscordRestShape, adopt: Adopt) =>
  (payload: DiscordPayload) =>
    rest.updateMessage(channelId, id, payload as never).pipe(
      Effect.map(adopt),
      Effect.mapError((cause) => error("updateMessage", cause)),
    );

const replyOf =
  (channelId: string, id: string, rest: DiscordRestShape, adopt: Adopt) =>
  (payload: DiscordPayload) =>
    rest
      .createMessage(channelId, {
        ...(payload as Record<string, unknown>),
        message_reference: { message_id: id },
      } as never)
      .pipe(
        Effect.map(adopt),
        Effect.mapError((cause) => error("createMessage", cause)),
      );

/** A message received over the Gateway, with the REST operations Arona uses. */
export class GatewayMessage extends RestMessage {
  override readonly raw: RawMessage;

  constructor(options: {
    readonly raw: unknown;
    readonly client: unknown;
    readonly rest: DiscordRestShape;
  }) {
    const { client, rest } = options;
    const raw = rawMessageOf(options.raw);
    const summary = messageSummary(raw);
    const adopt: Adopt = (body) => new GatewayMessage({ raw: body, client, rest });
    super({
      ...summary,
      client,
      channel: channelOf(raw, summary.channelId, client, rest, adopt),
      raw,
      edit: editOf(summary.channelId, summary.id, rest, adopt),
      reply: replyOf(summary.channelId, summary.id, rest, adopt),
    });
    this.raw = raw;
  }
}
