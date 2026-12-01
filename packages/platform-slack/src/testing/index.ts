import { Effect } from "effect";
import type { KnownBlock } from "@slack/types";
import type { ChatPostMessageResponse, ChatUpdateResponse } from "@slack/web-api";
import type {
  SlackActionPayload,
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

const hasString = (record: Record<string, unknown>, key: string): boolean =>
  typeof record[key] === "string";

const isSlackAction = (value: unknown): boolean =>
  isRecord(value) && hasString(value, "type") && hasString(value, "action_id");

const isSlackActionBody = (value: unknown): boolean =>
  isRecord(value) &&
  value["type"] === "block_actions" &&
  isRecord(value["user"]) &&
  hasString(value["user"], "id") &&
  hasString(value["user"], "username");

const hasActionHandlers = (value: Record<string, unknown>): boolean =>
  typeof value["ack"] === "function" &&
  typeof value["respond"] === "function" &&
  typeof value["say"] === "function";

const isSlackActionPayload = (value: unknown): value is SlackActionPayload =>
  isRecord(value) &&
  isSlackAction(value["action"]) &&
  isRecord(value["payload"]) &&
  isSlackActionBody(value["body"]) &&
  hasActionHandlers(value);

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
