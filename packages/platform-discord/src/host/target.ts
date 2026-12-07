import {
  type BotMessageTarget,
  MessageErrorCode,
  MessageRepair,
  type MessageTargetError,
  makeBotMessageTarget,
  messageTargetError,
} from "@arona/core";
import { Effect, Predicate } from "effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type {
  DiscordComponent,
  DiscordInteraction,
  DiscordMessage,
  MessageAttachment,
} from "../model";
import { EMPTY_STRING } from "../constants";
import type { DiscordMessageError } from "../errors";
import { MessageFlags } from "@arona/transport-discord/types";
import type { InteractionRef, MessageRenderOptions, MessageSnapshot } from "../types";

const MESSAGE_FLAGS = MessageFlags.IsComponentsV2;
const EPHEMERAL_FLAG = MessageFlags.Ephemeral;

const isInteraction = (ref: unknown): ref is DiscordInteraction =>
  Predicate.isObject(ref) && typeof ref["isRepliable"] === "function" && "reply" in ref;

const isMessage = (ref: unknown): ref is DiscordMessage =>
  !isInteraction(ref) && Predicate.isObject(ref) && "edit" in ref && "reply" in ref;

const isSendable = (
  ref: unknown,
): ref is {
  send(payload: ReplyPayload): Effect.Effect<DiscordMessage, DiscordMessageError>;
} => Predicate.isObject(ref) && "send" in ref;

const messageOfResponse = (response: unknown): DiscordMessage | undefined => {
  if (!Predicate.isObject(response)) return undefined;
  const resource = response["resource"];
  if (!Predicate.isObject(resource)) return undefined;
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
    messageTargetError(message, error, MessageErrorCode.send, MessageRepair.send);

/** The Discord message target for one rendered message. */
export type DiscordMessageTarget = BotMessageTarget<DiscordMessage, MessageSnapshot>;

/**
 * Creates the Discord message target.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive while
 * Discord is still handling one are coalesced.
 */
export const makeDiscordMessageTarget = (
  ref: InteractionRef,
  options: MessageRenderOptions = {},
): DiscordMessageTarget => {
  const payloadOf = (snapshot: MessageSnapshot, includeFlags: boolean): ReplyPayload => {
    const isEmpty = snapshot.components.length === 0;
    const ephemeral = options.ephemeral === true;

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
  };

  const send = (snapshot: MessageSnapshot): Effect.Effect<DiscordMessage, MessageTargetError> =>
    Effect.suspend(() => {
      const current = target.message;
      if (!current) {
        const payload = payloadOf(snapshot, true);

        if (isMessage(ref)) {
          return ref
            .reply(payload)
            .pipe(Effect.mapError(targetError("Discord did not return a message")));
        }

        if (isSendable(ref)) {
          return ref
            .send(payload)
            .pipe(Effect.mapError(targetError("Discord did not return a message")));
        }

        if (isInteraction(ref)) {
          return ref.reply({ ...payload, withResponse: true }).pipe(
            Effect.mapError(targetError("Discord did not return a message")),
            Effect.flatMap((response) => {
              const message = messageOfResponse(response);
              return message === undefined
                ? Effect.fail(
                    messageTargetError(
                      "Discord did not return a message",
                      new Error("Missing response message"),
                    ),
                  )
                : Effect.succeed(message);
            }),
          );
        }

        return Effect.fail(
          messageTargetError(
            "Unsupported Discord message reference",
            new Error("Unsupported reference"),
            MessageErrorCode.unsupported,
            MessageRepair.unsupported,
          ),
        );
      }

      if (options.ephemeral && isInteraction(ref) && ref.editReply !== undefined) {
        return ref
          .editReply(payloadOf(snapshot, false))
          .pipe(Effect.as(current), Effect.mapError(targetError("Discord edit failed")));
      }

      return current
        .edit(payloadOf(snapshot, false))
        .pipe(Effect.mapError(targetError("Discord edit failed")));
    });

  const target = makeBotMessageTarget<DiscordMessage, MessageSnapshot>({
    platform: "discord",
    send,
    // The host computes this during its single commit walk. The fallback keeps
    // a snapshot built by a caller without a fingerprint correct.
    fingerprint: (snapshot) =>
      snapshot.fingerprint ??
      JSON.stringify({
        components: snapshot.components,
        files: snapshot.files.map((file) => file.name),
      }),
    ...(options.resume === undefined
      ? {}
      : {
          seed: {
            message: options.resume,
            skipInitial: options.skipInitial ?? true,
          },
        }),
  });

  return target;
};

/** The message target service for one rendered message. */
export class MessageTarget extends Context.Service<MessageTarget, DiscordMessageTarget>()(
  "@arona/platform-discord/host/MessageTarget",
) {
  static readonly layer = (
    ref: InteractionRef,
    options: MessageRenderOptions = {},
  ): Layer.Layer<MessageTarget> =>
    Layer.effect(
      MessageTarget,
      Effect.acquireRelease(
        Effect.sync(() => makeDiscordMessageTarget(ref, options)),
        (target) => Effect.sync(() => target.close()),
      ),
    );

  static readonly layerFrom = (target: DiscordMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
