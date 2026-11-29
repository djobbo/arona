import { MessageFlags } from "dfx/types";
import { Effect } from "effect";
import { DiscordMessageError } from "../errors";
import type { DiscordMember } from "../model";
import type { DiscordRestShape } from "../rest";
import { RestMessage } from "../http";

interface RawMessage {
  readonly id?: string;
  readonly channel_id?: string;
  readonly guild_id?: string;
  readonly content?: string;
  readonly author?: { readonly id?: string; readonly username?: string; readonly bot?: boolean };
  readonly member?: unknown;
  readonly flags?: number;
}

const error = (operation: string, cause: unknown): DiscordMessageError =>
  new DiscordMessageError({
    operation,
    message: `Discord ${operation} failed`,
    cause,
  });

/** A message received over the Gateway, with the REST operations Arona uses. */
export class GatewayMessage extends RestMessage {
  override readonly raw: RawMessage;

  constructor(options: {
    readonly raw: RawMessage;
    readonly client: unknown;
    readonly rest: DiscordRestShape;
  }) {
    const { raw, client, rest } = options;
    const id = raw.id ?? "";
    const channelId = raw.channel_id ?? "";
    const adopt = (body: unknown): GatewayMessage =>
      new GatewayMessage({ raw: (body ?? {}) as RawMessage, client, rest });
    super({
      id,
      channelId,
      guildId: raw.guild_id,
      content: raw.content ?? "",
      author: {
        id: raw.author?.id ?? "",
        username: raw.author?.username ?? "",
        ...(raw.author?.bot === undefined ? {} : { bot: raw.author.bot }),
      },
      ephemeral: (Number(raw.flags ?? 0) & MessageFlags.Ephemeral) !== 0,
      client,
      member: raw.member as DiscordMember | undefined,
      channel: {
        id: channelId,
        ...(raw.guild_id === undefined ? {} : { guildId: raw.guild_id }),
        client,
        send: (payload: unknown) =>
          rest
            .createMessage(channelId, payload as never)
            .pipe(
              Effect.map(adopt),
              Effect.mapError((cause) => error("createMessage", cause)),
            ),
      },
      raw,
      edit: (payload) =>
        rest
          .updateMessage(channelId, id, payload as never)
          .pipe(
            Effect.map(adopt),
            Effect.mapError((cause) => error("updateMessage", cause)),
          ),
      reply: (payload) =>
        rest
          .createMessage(channelId, {
            ...(payload as Record<string, unknown>),
            message_reference: { message_id: id },
          } as never)
          .pipe(
            Effect.map(adopt),
            Effect.mapError((cause) => error("createMessage", cause)),
          ),
    });
    this.raw = raw;
  }
}
