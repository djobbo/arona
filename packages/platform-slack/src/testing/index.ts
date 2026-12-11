import { Effect } from "effect";
import type {
  SlackActionPayload,
  SlackApiResponse,
  SlackBlock,
  SlackCommandPayload,
  SlackMessageRef,
  SlackOptionsPayload,
  SlackPostMessageRequest,
  SlackUpdateRequest,
  SlackModalView,
  SlackViewClosedPayload,
  SlackViewStateValue,
  SlackViewSubmissionPayload,
  SlackWebClientShape,
} from "../types";

/** A Web API client that records every post, update and opened view. */
export class FakeSlackClient implements SlackWebClientShape {
  readonly sent: SlackPostMessageRequest[] = [];
  readonly updated: SlackUpdateRequest[] = [];
  readonly opened: Array<{ readonly trigger_id: string; readonly view: SlackModalView }> = [];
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

  readonly views = {
    open: (request: {
      readonly trigger_id: string;
      readonly view: SlackModalView;
    }): Effect.Effect<SlackApiResponse> =>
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
): ReadonlyArray<SlackBlock> => request?.blocks ?? [];

/** A fake block action with a recorded Effect-native acknowledgement. */
export const fakeAction = (actionId: string, type = "button") => {
  const acks: unknown[] = [];
  const action = {
    type,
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
      trigger_id: "trigger-1",
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };

  return { payload, acks };
};

/** A fake modal submission with a recorded acknowledgement. */
export const fakeViewSubmission = (
  callbackId: string,
  values: Readonly<Record<string, Readonly<Record<string, SlackViewStateValue>>>> = {},
) => {
  const acks: unknown[] = [];
  const view = { id: "V1", callback_id: callbackId, state: { values } };
  const payload: SlackViewSubmissionPayload = {
    _tag: "view_submission",
    payload: view,
    body: {
      type: "view_submission",
      user: { id: "U123", username: "tester" },
      view,
      trigger_id: "trigger-1",
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };
  return { payload, acks };
};

/** A fake view close with a recorded acknowledgement. */
export const fakeViewClosed = (callbackId: string) => {
  const acks: unknown[] = [];
  const view = { id: "V1", callback_id: callbackId };
  const payload: SlackViewClosedPayload = {
    _tag: "view_closed",
    payload: view,
    body: {
      type: "view_closed",
      user: { id: "U123", username: "tester" },
      view,
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };
  return { payload, acks };
};

/** A fake external-select options request with a recorded acknowledgement. */
export const fakeOptions = (actionId: string, value = "") => {
  const acks: unknown[] = [];
  const payload: SlackOptionsPayload = {
    _tag: "options",
    body: {
      type: "block_suggestion",
      action_id: actionId,
      value,
      user: { id: "U123", username: "tester" },
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };
  return { payload, acks };
};

/** A fake slash command with a recorded acknowledgement. */
export const fakeCommand = (name: string, text = "", triggerId = "trigger-1") => {
  const acks: unknown[] = [];
  const payload: SlackCommandPayload = {
    _tag: "slash_command",
    command: `/${name}`,
    text,
    body: {
      type: "slash_command",
      command: `/${name}`,
      text,
      trigger_id: triggerId,
      response_url: "https://hooks.slack.com/commands/1",
      user_id: "U123",
      channel_id: "C123",
    },
    ack: Effect.sync(() => {
      acks.push(true);
    }),
  };
  return { payload, acks };
};
