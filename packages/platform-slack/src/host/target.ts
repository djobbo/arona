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
import type {
  MessageRenderOptions,
  SlackBlock,
  SlackMessage,
  SlackMessageRef,
  SlackWebClientShape,
} from "../types";
import { SlackWebClient } from "../client";

/** The Slack message target for one rendered message. */
export type SlackMessageTarget = BotMessageTarget<SlackMessage, ReadonlyArray<SlackBlock>>;

/**
 * Creates the Slack message target.
 *
 * The shared target keeps only the newest snapshot, so edits that arrive while
 * Slack is still handling one are coalesced.
 */
export const makeSlackMessageTarget = (
  client: SlackWebClientShape,
  ref: SlackMessageRef,
  options: MessageRenderOptions = {},
): SlackMessageTarget => {
  let target: SlackMessageTarget;
  target = makeBotMessageTarget<SlackMessage, ReadonlyArray<SlackBlock>>({
    platform: "slack",
    fingerprint: (snapshot) => JSON.stringify(snapshot),
    send: (snapshot) =>
      Effect.suspend(() => {
        const current = target.message;
        const blocks = [...snapshot];
        const fallback = blocks.length === 0 ? " " : undefined;

        if (!current) {
          const threadTs = options.replyInThread === false ? undefined : (ref.thread_ts ?? ref.ts);

          // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Slack's SDK types chat.postMessage failures as unknown; the error is mapped to MessageTargetError in this pipe.
          return client.chat
            .postMessage({
              channel: ref.channel,
              ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
              blocks,
              ...(fallback === undefined ? {} : { text: fallback }),
            })
            .pipe(
              Effect.mapError((cause) =>
                messageTargetError(
                  "Slack chat.postMessage failed",
                  cause,
                  MessageErrorCode.send,
                  MessageRepair.send,
                ),
              ),
              Effect.flatMap((response) =>
                response.ok === false || !response.ts
                  ? Effect.fail(
                      messageTargetError(
                        `Slack chat.postMessage failed: ${response.error ?? "missing ts"}`,
                        new Error("Slack postMessage failed"),
                        MessageErrorCode.send,
                        MessageRepair.send,
                      ),
                    )
                  : Effect.succeed({
                      channel: response.channel ?? ref.channel,
                      ts: response.ts,
                      raw: response,
                    }),
              ),
            );
        }

        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Slack's SDK types chat.update failures as unknown; the error is mapped to MessageTargetError in this pipe.
        return client.chat
          .update({
            channel: current.channel,
            ts: current.ts,
            blocks,
            ...(fallback === undefined ? {} : { text: fallback }),
          })
          .pipe(
            Effect.mapError((cause) =>
              messageTargetError(
                "Slack chat.update failed",
                cause,
                MessageErrorCode.send,
                MessageRepair.send,
              ),
            ),
            Effect.flatMap((response) =>
              response.ok === false
                ? Effect.fail(
                    messageTargetError(
                      `Slack chat.update failed: ${response.error ?? "unknown"}`,
                      new Error("Slack update failed"),
                      MessageErrorCode.send,
                      MessageRepair.send,
                    ),
                  )
                : Effect.succeed(current),
            ),
          );
      }),
  });
  return target;
};

/** The message target service for one rendered Slack message. */
export class MessageTarget extends Context.Service<MessageTarget, SlackMessageTarget>()(
  "@arona/platform-slack/host/MessageTarget",
) {
  static readonly layer = (
    ref: SlackMessageRef,
    options: MessageRenderOptions = {},
  ): Layer.Layer<MessageTarget, never, SlackWebClient> =>
    Layer.effect(
      MessageTarget,
      Effect.gen(function* () {
        const client = yield* SlackWebClient;
        return yield* Effect.acquireRelease(
          Effect.sync(() => makeSlackMessageTarget(client, ref, options)),
          (target) => Effect.sync(() => target.close()),
        );
      }),
    );

  static readonly layerFrom = (target: SlackMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
