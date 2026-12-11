import {
  type BotMessageTarget,
  MessageErrorCode,
  MessageRepair,
  makeBotMessageTarget,
  messageTargetError,
} from "@arona/core";
import { Effect } from "effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { isNotModified } from "../transport/errors";
import { TelegramTransport } from "../transport/transport";
import type { TelegramTransportShape } from "../transport/types";
import type {
  MessageRenderOptions,
  TelegramMessage,
  TelegramMessagePayload,
  TelegramMessageRef,
} from "../types";

/** The Telegram message target for one rendered message. */
export type TelegramMessageTarget = BotMessageTarget<TelegramMessage, TelegramMessagePayload>;

const failed = (operation: string, cause: unknown) =>
  messageTargetError(
    `Telegram ${operation} failed`,
    cause,
    MessageErrorCode.send,
    MessageRepair.send,
  );

/**
 * Creates the Telegram message target.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive while
 * Telegram is still handling one are coalesced. Telegram answers "message is
 * not modified" for a no-op edit; that is treated as success so an unchanged
 * render never fails the message.
 */
export const makeTelegramMessageTarget = (
  transport: TelegramTransportShape,
  ref: TelegramMessageRef,
  options: MessageRenderOptions = {},
): TelegramMessageTarget => {
  let target: TelegramMessageTarget;
  const seed =
    ref.messageId === undefined
      ? undefined
      : {
          message: { chatId: ref.chatId, messageId: ref.messageId, text: "" },
          skipInitial: false,
        };
  target = makeBotMessageTarget<TelegramMessage, TelegramMessagePayload>({
    platform: "telegram",
    fingerprint: (snapshot) => JSON.stringify(snapshot),
    ...(seed === undefined ? {} : { seed }),
    send: (snapshot) =>
      Effect.suspend(() => {
        const current = target.message;
        if (current === null) {
          const typing =
            options.typing === true
              ? transport
                  .sendChatAction({ chatId: ref.chatId, action: "typing" })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("Telegram typing indicator failed", cause),
                    ),
                  )
              : Effect.void;
          return typing.pipe(
            Effect.andThen(
              transport.sendMessage({
                chatId: ref.chatId,
                message: snapshot,
                ...(ref.replyToMessageId === undefined
                  ? {}
                  : { replyToMessageId: ref.replyToMessageId }),
              }),
            ),
            Effect.mapError((cause) => failed("sendMessage", cause)),
          );
        }
        return transport
          .editMessage({ chatId: current.chatId, messageId: current.messageId, message: snapshot })
          .pipe(
            Effect.catchIf(isNotModified, () => Effect.succeed(current)),
            Effect.mapError((cause) => failed("editMessageText", cause)),
          );
      }),
  });
  return target;
};

/** The message target service for one rendered Telegram message. */
export class MessageTarget extends Context.Service<MessageTarget, TelegramMessageTarget>()(
  "@arona/platform-telegram/host/MessageTarget",
) {
  static readonly layer = (
    ref: TelegramMessageRef,
    options: MessageRenderOptions = {},
  ): Layer.Layer<MessageTarget, never, TelegramTransport> =>
    Layer.effect(
      MessageTarget,
      Effect.gen(function* () {
        const transport = yield* TelegramTransport;
        return yield* Effect.acquireRelease(
          Effect.sync(() => makeTelegramMessageTarget(transport, ref, options)),
          (target) => Effect.sync(() => target.close()),
        );
      }),
    );

  static readonly layerFrom = (target: TelegramMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
