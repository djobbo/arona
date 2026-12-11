import {
  type BotMessageRoot,
  MessageErrorCode,
  MessageRepair,
  makeBotMessageTarget,
  messageTargetError,
  type BotMessageTarget,
} from "@arona/core";
import { Effect } from "effect";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { ADAPTIVE_CARD_CONTENT_TYPE } from "../card";
import { TeamsTransport, type TeamsTransportShape } from "../transport/transport";
import type {
  TeamsActivity,
  TeamsConversationReference,
  TeamsInvokePayload,
} from "../transport/types";
import type { TeamsCardSnapshot, TeamsMessage } from "../types";
import type { TeamsHost } from "./index";

/** The Teams message target for one rendered message. */
export type TeamsMessageTarget = BotMessageTarget<TeamsMessage, TeamsCardSnapshot>;

/** The explicit lifecycle handle for one Teams message. */
export type TeamsMessageRoot = BotMessageRoot<
  TeamsHost,
  TeamsMessage,
  TeamsCardSnapshot,
  TeamsInvokePayload
>;

const activityOf = (snapshot: TeamsCardSnapshot): TeamsActivity => ({
  type: "message",
  attachments: [{ contentType: ADAPTIVE_CARD_CONTENT_TYPE, content: snapshot.card }],
});

/**
 * Creates the Teams message target.
 *
 * The shared target keeps only the newest card, so edits that arrive while an
 * earlier Bot Framework call is in flight are coalesced.
 */
export const makeTeamsMessageTarget = (
  transport: TeamsTransportShape,
  reference: TeamsConversationReference,
): TeamsMessageTarget => {
  let target: TeamsMessageTarget;
  target = makeBotMessageTarget<TeamsMessage, TeamsCardSnapshot>({
    platform: "teams",
    fingerprint: (snapshot) => snapshot.cardId,
    send: (snapshot) =>
      Effect.suspend(() => {
        const current = target.message;
        const activity = activityOf(snapshot);

        if (current === null) {
          return transport.sendActivity(reference, activity).pipe(
            Effect.mapError((cause) =>
              messageTargetError(
                "Teams activity send failed",
                cause,
                MessageErrorCode.send,
                MessageRepair.send,
              ),
            ),
            Effect.map((response) => ({
              id: response.id,
              conversationId: reference.conversation.id,
              serviceUrl: reference.serviceUrl,
              activity,
            })),
          );
        }

        return transport.updateActivity(reference, current.id, activity).pipe(
          Effect.mapError((cause) =>
            messageTargetError(
              "Teams activity update failed",
              cause,
              MessageErrorCode.send,
              MessageRepair.send,
            ),
          ),
          Effect.map((response) => ({
            id: response.id,
            conversationId: current.conversationId,
            serviceUrl: current.serviceUrl,
            activity,
          })),
        );
      }),
  });
  return target;
};

/** The message target service for one rendered Teams message. */
export class MessageTarget extends Context.Service<MessageTarget, TeamsMessageTarget>()(
  "@arona/platform-teams/host/MessageTarget",
) {
  static readonly layer = (
    reference: TeamsConversationReference,
  ): Layer.Layer<MessageTarget, never, TeamsTransport> =>
    Layer.effect(
      MessageTarget,
      Effect.gen(function* () {
        const transport = yield* TeamsTransport;
        return yield* Effect.acquireRelease(
          Effect.sync(() => makeTeamsMessageTarget(transport, reference)),
          (target) => Effect.sync(() => target.close()),
        );
      }),
    );

  static readonly layerFrom = (target: TeamsMessageTarget): Layer.Layer<MessageTarget> =>
    Layer.succeed(MessageTarget, target);
}
