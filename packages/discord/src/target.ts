import { BotMessageTarget } from "@arona/core";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type {
  APIMessageTopLevelComponent,
  AttachmentBuilder,
  Interaction,
  Message,
} from "discord.js";
import { EMPTY_STRING } from "./constants";
import type { InteractionRef, MessageRenderOptions, MessageSnapshot } from "./types";

const MESSAGE_FLAGS = 1 << 15;
const EPHEMERAL_FLAG = 1 << 6;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isInteraction = (ref: unknown): ref is Interaction =>
  isRecord(ref) && typeof ref["isRepliable"] === "function" && typeof ref["reply"] === "function";

const isMessage = (ref: unknown): ref is Message =>
  !isInteraction(ref) &&
  isRecord(ref) &&
  typeof ref["edit"] === "function" &&
  typeof ref["reply"] === "function";

const isSendable = (ref: unknown): ref is { send(payload: ReplyPayload): Promise<Message> } =>
  isRecord(ref) && typeof ref["send"] === "function";

const messageOfResponse = (response: unknown): Message | undefined => {
  if (!isRecord(response)) return undefined;
  const resource = response["resource"];
  if (!isRecord(resource)) return undefined;
  const message = resource["message"];
  return isMessage(message) ? message : undefined;
};

type ReplyPayload = {
  components: ReadonlyArray<APIMessageTopLevelComponent>;
  files: ReadonlyArray<AttachmentBuilder>;
  content?: string;
  flags?: number;
};

/**
 * Sends the first payload and edits the message after that.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive
 * while Discord is still handling one are coalesced.
 */
export class DiscordMessageTarget extends BotMessageTarget<Message, MessageSnapshot> {
  readonly #ref: InteractionRef;
  readonly #options: MessageRenderOptions;

  constructor(ref: InteractionRef, options: MessageRenderOptions = {}) {
    super("discord", options.telemetry);
    this.#ref = ref;
    this.#options = options;
    if (options.resume !== undefined) {
      this.seed(options.resume, { skipInitial: options.skipInitial ?? true });
    }
  }

  #payload(snapshot: MessageSnapshot, includeFlags: boolean): ReplyPayload {
    const isEmpty = snapshot.components.length === 0;
    const ephemeral = this.#options.ephemeral === true;

    return {
      components: snapshot.components,
      files: snapshot.files,
      ...(isEmpty ? { content: EMPTY_STRING } : {}),
      ...(includeFlags
        ? {
            flags: MESSAGE_FLAGS | (ephemeral ? EPHEMERAL_FLAG : 0),
          }
        : {}),
    };
  }

  protected fingerprint(snapshot: MessageSnapshot): string {
    return JSON.stringify({
      components: snapshot.components,
      files: snapshot.files.map((file) => file.name),
    });
  }

  protected async send(snapshot: MessageSnapshot): Promise<Message> {
    const current = this.currentMessage;
    if (!current) {
      const payload = this.#payload(snapshot, true);

      if (isMessage(this.#ref)) {
        return this.#ref.reply(payload);
      }

      if (isSendable(this.#ref)) return this.#ref.send(payload);

      if (isInteraction(this.#ref)) {
        const response = await this.#ref.reply({
          ...payload,
          withResponse: true,
        });
        const message = messageOfResponse(response);
        if (!message) throw new Error("Discord did not return a message");
        return message;
      }

      throw new Error("Unsupported Discord message reference");
    }

    if (this.#options.ephemeral && isInteraction(this.#ref) && this.#ref.editReply !== undefined) {
      await this.#ref.editReply(this.#payload(snapshot, false));
      return current;
    }

    await current.edit(this.#payload(snapshot, false));
    return current;
  }
}

/** The message target service for one rendered message. */
export class MessageTarget extends Context.Service<MessageTarget, DiscordMessageTarget>()(
  "@arona/discord/MessageTarget",
) {
  static readonly layer = (
    ref: InteractionRef,
    options: MessageRenderOptions = {},
  ): Layer.Layer<MessageTarget> => MessageTarget.fromTarget(new DiscordMessageTarget(ref, options));

  static readonly fromTarget = (target: DiscordMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
