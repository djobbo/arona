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
import type { GoogleChatMessage, GoogleChatMessagePayload } from "../schema";
import { GoogleChatTransport } from "../transport/transport";
import type { GoogleChatMessageRef, GoogleChatTransportShape } from "../transport/types";
import type { MessageRenderOptions } from "../types";

/** The Google Chat message target for one rendered message. */
export type GoogleChatMessageTarget = BotMessageTarget<GoogleChatMessage, GoogleChatMessagePayload>;

const payloadOf = (snapshot: GoogleChatMessagePayload): GoogleChatMessagePayload =>
  snapshot.cardsV2.length === 0 && (snapshot.text === undefined || snapshot.text.length === 0)
    ? { ...snapshot, text: " " }
    : snapshot;

/**
 * Creates the Google Chat message target.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive while
 * Google Chat is still handling one are coalesced.
 */
export const makeGoogleChatMessageTarget = (
  transport: GoogleChatTransportShape,
  ref: GoogleChatMessageRef,
  options: MessageRenderOptions = {},
): GoogleChatMessageTarget => {
  let target: GoogleChatMessageTarget;
  target = makeBotMessageTarget<GoogleChatMessage, GoogleChatMessagePayload>({
    platform: "google-chat",
    fingerprint: (snapshot) => JSON.stringify(snapshot),
    send: (snapshot) =>
      Effect.suspend(() => {
        const current = target.message;
        const message = payloadOf(snapshot);

        if (current === null) {
          const thread =
            options.replyInThread === false || ref.threadName === undefined
              ? undefined
              : { name: ref.threadName };
          return transport
            .send({
              space: ref.space,
              message,
              ...(thread === undefined ? {} : { thread }),
              ...(thread === undefined
                ? {}
                : { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" }),
            })
            .pipe(
              Effect.mapError((cause) =>
                messageTargetError(
                  "Google Chat message send failed",
                  cause,
                  MessageErrorCode.send,
                  MessageRepair.send,
                ),
              ),
            );
        }

        return transport.update({ messageName: current.name, message }).pipe(
          Effect.as(current),
          Effect.mapError((cause) =>
            messageTargetError(
              "Google Chat message edit failed",
              cause,
              MessageErrorCode.send,
              MessageRepair.send,
            ),
          ),
        );
      }),
  });
  return target;
};

/** The message target service for one rendered Google Chat message. */
export class MessageTarget extends Context.Service<MessageTarget, GoogleChatMessageTarget>()(
  "@arona/platform-google-chat/host/MessageTarget",
) {
  static readonly layer = (
    ref: GoogleChatMessageRef,
    options: MessageRenderOptions = {},
  ): Layer.Layer<MessageTarget, never, GoogleChatTransport> =>
    Layer.effect(
      MessageTarget,
      Effect.gen(function* () {
        const transport = yield* GoogleChatTransport;
        return yield* Effect.acquireRelease(
          Effect.sync(() => makeGoogleChatMessageTarget(transport, ref, options)),
          (target) => Effect.sync(() => target.close()),
        );
      }),
    );

  static readonly layerFrom = (target: GoogleChatMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
