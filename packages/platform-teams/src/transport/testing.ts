import { Effect, Layer } from "effect";
import { TeamsTransport, teamsTransportCapabilities, type TeamsTransportShape } from "./transport";
import type {
  AdaptiveCardInvoke,
  TeamsActivity,
  TeamsConversationReference,
  TeamsInvokePayload,
  TeamsResourceResponse,
} from "./types";

/** One recorded transport call. */
export interface TeamsSentActivity {
  readonly reference: TeamsConversationReference;
  readonly activity: TeamsActivity;
}

/** One recorded in-place edit. */
export interface TeamsUpdatedActivity extends TeamsSentActivity {
  readonly activityId: string;
}

/**
 * A deterministic in-memory Teams transport.
 *
 * Activity ids are `activity-1`, `activity-2`, ... in call order, so tests can
 * assert on exact ids without supplying a clock or randomness.
 */
export class FakeTeamsTransport implements TeamsTransportShape {
  readonly mode = "fake" as const;
  readonly capabilities = teamsTransportCapabilities.fake;
  readonly sent: Array<TeamsSentActivity> = [];
  readonly updated: Array<TeamsUpdatedActivity> = [];
  readonly stop = Effect.void;
  #counter = 0;

  sendActivity(
    reference: TeamsConversationReference,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse> {
    return Effect.sync(() => {
      this.sent.push({ reference, activity });
      this.#counter += 1;
      return { id: `activity-${this.#counter}` };
    });
  }

  updateActivity(
    reference: TeamsConversationReference,
    activityId: string,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse> {
    return Effect.sync(() => {
      this.updated.push({ reference, activityId, activity });
      return { id: activityId };
    });
  }

  static readonly layer = (
    transport: FakeTeamsTransport = new FakeTeamsTransport(),
  ): Layer.Layer<TeamsTransport> => Layer.succeed(TeamsTransport, TeamsTransport.of(transport));
}

/** A deterministic conversation reference for tests and examples. */
export const fakeConversationReference = (
  overrides: Partial<TeamsConversationReference> = {},
): TeamsConversationReference => ({
  activityId: "activity-inbound",
  user: { id: "user-1", name: "Tester" },
  bot: { id: "bot-1", name: "Arona" },
  conversation: {
    id: "conversation-1",
    name: "Test chat",
    tenantId: "tenant-1",
    conversationType: "personal",
  },
  channelId: "msteams",
  serviceUrl: "https://smba.trafficmanager.net/teams",
  ...overrides,
});

/** A fake `adaptiveCard/action` invoke with a recorded acknowledgement. */
export const fakeInvoke = (
  actionId: string,
): {
  readonly payload: TeamsInvokePayload;
  readonly acks: Array<string>;
} => {
  const acks: Array<string> = [];
  const action = {
    type: "Action.Execute",
    id: actionId,
    verb: actionId,
    data: { actionId },
  };
  const activity: AdaptiveCardInvoke = {
    type: "invoke",
    name: "adaptiveCard/action",
    value: { action, actionId },
  };
  return {
    payload: {
      action,
      activity,
      ack: Effect.sync(() => {
        acks.push(actionId);
      }),
    },
    acks,
  };
};
