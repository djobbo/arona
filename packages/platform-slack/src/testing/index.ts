import { Effect } from "effect";
import type {
  SlackActionPayload,
  SlackApiResponse,
  SlackBlock,
  SlackMessageRef,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackWebClientShape,
} from "../types";

/** A Web API client that records every post and update. */
export class FakeSlackClient implements SlackWebClientShape {
  readonly sent: SlackPostMessageRequest[] = [];
  readonly updated: SlackUpdateRequest[] = [];
  #counter = 0;

  readonly chat = {
    postMessage: (request: SlackPostMessageRequest): Effect.Effect<SlackApiResponse> =>
      Effect.sync(() => {
        this.sent.push(request);
        this.#counter++;
        return {
          ok: true,
          channel: request.channel,
          ts: `ts-${this.#counter}`,
        };
      }),
    update: (request: SlackUpdateRequest): Effect.Effect<SlackApiResponse> =>
      Effect.sync(() => {
        this.updated.push(request);
        return { ok: true, channel: request.channel, ts: request.ts };
      }),
  };
}

export const messageRef = (overrides: Partial<SlackMessageRef> = {}): SlackMessageRef => ({
  channel: "C123",
  ts: "111.222",
  ...overrides,
});

export const blocksOf = (
  request: SlackPostMessageRequest | SlackUpdateRequest | undefined,
): ReadonlyArray<SlackBlock> => request?.blocks ?? [];

/** A fake block action with a recorded Effect-native acknowledgement. */
export const fakeAction = (actionId: string) => {
  const acks: unknown[] = [];
  const action = {
    type: "button",
    action_id: actionId,
    block_id: "block",
  };
  const payload: SlackActionPayload = {
    action,
    payload: action,
    body: {
      type: "block_actions",
      actions: [action],
      user: { id: "U123", username: "tester" },
      team: null,
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };

  return { payload, acks };
};
