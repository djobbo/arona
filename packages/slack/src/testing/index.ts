import { Effect } from "effect";
import type { KnownBlock } from "@slack/types";
import type { ChatPostMessageResponse, ChatUpdateResponse } from "@slack/web-api";
import type {
  SlackActionPayload,
  SlackMessageRef,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackWebClient,
} from "../types";

/** A Web API client that records every post and update. */
export class FakeSlackClient implements SlackWebClient {
  readonly sent: SlackPostMessageRequest[] = [];
  readonly updated: SlackUpdateRequest[] = [];
  #counter = 0;

  readonly chat = {
    postMessage: (request: SlackPostMessageRequest): Effect.Effect<ChatPostMessageResponse> =>
      Effect.sync(() => {
        this.sent.push(request);
        this.#counter++;
        return {
          ok: true,
          channel: request.channel,
          ts: `ts-${this.#counter}`,
        };
      }),
    update: (request: SlackUpdateRequest): Effect.Effect<ChatUpdateResponse> =>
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
): ReadonlyArray<KnownBlock> => request?.blocks ?? [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isSlackActionPayload = (value: unknown): value is SlackActionPayload => {
  if (!isRecord(value)) return false;
  const { action, body, payload, ack, respond, say } = value;
  if (!isRecord(action) || typeof action.type !== "string") return false;
  if (typeof action.action_id !== "string") return false;
  if (!isRecord(payload)) return false;
  if (!isRecord(body) || body.type !== "block_actions") return false;
  if (!isRecord(body.user)) return false;
  if (typeof body.user.id !== "string" || typeof body.user.username !== "string") return false;
  return typeof ack === "function" && typeof respond === "function" && typeof say === "function";
};

/** A fake block action with a recorded ack. */
export const fakeAction = (actionId: string) => {
  const acks: unknown[] = [];
  const action = {
    type: "button",
    action_id: actionId,
    block_id: "block",
  };
  const candidate: unknown = {
    action,
    payload: action,
    body: {
      type: "block_actions",
      actions: [],
      user: { id: "U123", username: "tester" },
      team: null,
    },
    ack: async () => {
      acks.push(true);
    },
    respond: async () => undefined,
    say: async () => undefined,
  };
  if (!isSlackActionPayload(candidate)) throw new Error("Invalid fake Slack action payload");

  return { payload: candidate, acks };
};
