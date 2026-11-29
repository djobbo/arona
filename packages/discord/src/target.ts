import { BotMessageTarget, MessageTargetError } from "@arona/core";
import { Effect } from "effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type {
  DiscordComponent,
  DiscordInteraction,
  DiscordMessage,
  MessageAttachment,
} from "./model";
import { EMPTY_STRING } from "./constants";
import type { DiscordMessageError } from "./errors";
import { MessageFlags } from "dfx/types";
import type { InteractionRef, MessageRenderOptions, MessageSnapshot } from "./types";

const MESSAGE_FLAGS = MessageFlags.IsComponentsV2;
const EPHEMERAL_FLAG = MessageFlags.Ephemeral;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isInteraction = (ref: unknown): ref is DiscordInteraction =>
  isRecord(ref) && typeof ref["isRepliable"] === "function" && "reply" in ref;

const isMessage = (ref: unknown): ref is DiscordMessage =>
  !isInteraction(ref) && isRecord(ref) && "edit" in ref && "reply" in ref;

const isSendable = (
  ref: unknown,
): ref is {
  send(payload: ReplyPayload): Effect.Effect<DiscordMessage, DiscordMessageError>;
} => isRecord(ref) && "send" in ref;

const messageOfResponse = (response: unknown): DiscordMessage | undefined => {
  if (!isRecord(response)) return undefined;
  const resource = response["resource"];
  if (!isRecord(resource)) return undefined;
  const message = resource["message"];
  if (isMessage(message)) return message;
  return isMessage(response) ? response : undefined;
};

type ReplyPayload = {
  components: ReadonlyArray<DiscordComponent>;
  files: ReadonlyArray<MessageAttachment>;
  content?: string;
  flags?: number;
};

const targetError =
  (message: string) =>
  (error: DiscordMessageError): MessageTargetError =>
    new MessageTargetError({ message, cause: error });

/**
 * Sends the first payload and edits the message after that.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive
 * while Discord is still handling one are coalesced.
 */
export class DiscordMessageTarget extends BotMessageTarget<DiscordMessage, MessageSnapshot> {
  readonly #ref: InteractionRef;
  readonly #options: MessageRenderOptions;

  constructor(ref: InteractionRef, options: MessageRenderOptions = {}) {
    super("discord");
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

  protected send(snapshot: MessageSnapshot): Effect.Effect<DiscordMessage, MessageTargetError> {
    return Effect.suspend(() => {
      const current = this.currentMessage;
      if (!current) {
        const payload = this.#payload(snapshot, true);

        if (isMessage(this.#ref)) {
          return this.#ref
            .reply(payload)
            .pipe(Effect.mapError(targetError("Discord did not return a message")));
        }

        if (isSendable(this.#ref)) {
          return this.#ref
            .send(payload)
            .pipe(Effect.mapError(targetError("Discord did not return a message")));
        }

        if (isInteraction(this.#ref)) {
          return this.#ref.reply({ ...payload, withResponse: true }).pipe(
            Effect.mapError(targetError("Discord did not return a message")),
            Effect.flatMap((response) => {
              const message = messageOfResponse(response);
              return message === undefined
                ? Effect.fail(
                    new MessageTargetError({
                      message: "Discord did not return a message",
                      cause: new Error("Missing response message"),
                    }),
                  )
                : Effect.succeed(message);
            }),
          );
        }

        return Effect.fail(
          new MessageTargetError({
            message: "Unsupported Discord message reference",
            cause: new Error("Unsupported reference"),
          }),
        );
      }

      if (
        this.#options.ephemeral &&
        isInteraction(this.#ref) &&
        this.#ref.editReply !== undefined
      ) {
        return this.#ref
          .editReply(this.#payload(snapshot, false))
          .pipe(Effect.as(current), Effect.mapError(targetError("Discord edit failed")));
      }

      return current
        .edit(this.#payload(snapshot, false))
        .pipe(Effect.mapError(targetError("Discord edit failed")));
    });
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
