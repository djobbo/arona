import { Effect, Predicate } from "effect";
import type { KnownBlock } from "@slack/types";
import type { ChatPostMessageResponse, ChatUpdateResponse } from "@slack/web-api";
import type {
  SlackActionPayload,
  SlackMessageRef,
  SlackOpenViewArguments,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackViewSubmissionPayload,
  SlackWebClientShape,
} from "../types";

/** A Web API client that records every post, update and opened view. */
export class FakeSlackClient implements SlackWebClientShape {
  readonly sent: SlackPostMessageRequest[] = [];
  readonly updated: SlackUpdateRequest[] = [];
  readonly opened: SlackOpenViewArguments[] = [];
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

  readonly views = {
    open: (request: SlackOpenViewArguments): Effect.Effect<unknown> =>
      Effect.sync(() => {
        this.opened.push(request);
        return { ok: true };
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
export const fakeAction = (actionId: string, type = "button") => {
  const acks: unknown[] = [];
  const action = {
    type,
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
      trigger_id: "trigger-1",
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

const isSlackViewSubmission = (value: unknown): value is SlackViewSubmissionPayload =>
  Predicate.isObject(value) &&
  Predicate.isObject(value["body"]) &&
  value["body"]["type"] === "view_submission" &&
  Predicate.isObject(value["payload"]) &&
  hasString(value["payload"], "callback_id") &&
  typeof value["ack"] === "function";

/** A fake view submission with a recorded ack. */
export const fakeViewSubmission = (
  callbackId: string,
  values: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
) => {
  const acks: unknown[] = [];
  const candidate: unknown = {
    payload: {
      id: "V1",
      callback_id: callbackId,
      state: { values },
    },
    body: {
      type: "view_submission",
      team: null,
      user: { id: "U123", name: "tester" },
      view: { id: "V1", callback_id: callbackId, state: { values } },
      trigger_id: "trigger-1",
    },
    ack: async () => {
      acks.push(true);
    },
    respond: async () => undefined,
  };
  if (!isSlackViewSubmission(candidate)) {
    throw new Error("Invalid fake Slack view submission payload");
  }
  return { payload: candidate, acks };
};
