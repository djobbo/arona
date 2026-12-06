// traits-ignore-file effect-native-apis-only: the fake implements Bolt's Promise-based ack/respond/say surface for tests.
import { Effect, Predicate } from "effect";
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

const hasString = (record: { readonly [key: PropertyKey]: unknown }, key: PropertyKey): boolean =>
  Predicate.isString(record[key]);

const isSlackAction = (value: unknown): boolean =>
  Predicate.isObject(value) && hasString(value, "type") && hasString(value, "action_id");

const isSlackActionBody = (value: unknown): boolean =>
  Predicate.isObject(value) &&
  value["type"] === "block_actions" &&
  Predicate.isObject(value["user"]) &&
  hasString(value["user"], "id") &&
  hasString(value["user"], "username");

const hasActionHandlers = (value: { readonly [key: PropertyKey]: unknown }): boolean =>
  typeof value["ack"] === "function" &&
  typeof value["respond"] === "function" &&
  typeof value["say"] === "function";

const isSlackActionPayload = (value: unknown): value is SlackActionPayload =>
  Predicate.isObject(value) &&
  isSlackAction(value["action"]) &&
  Predicate.isObject(value["payload"]) &&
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
