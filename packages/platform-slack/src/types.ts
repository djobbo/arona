import type { Effect } from "effect";
import type { Duration } from "effect";
import type { TimerOptions } from "@arona/core";
import type { KnownBlock } from "@slack/types";
import type { SlackApiResponse, SlackError } from "./transport";
import type { SlackActionPayload } from "./transport";

export type { SlackActionPayload, SlackApiResponse };

/** The Block Kit block type Arona serializes. */
export type SlackBlock = KnownBlock;

/** The part of a Slack message the renderer replies to. */
export interface SlackMessageRef {
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
}

/** The subset of a Slack message the message lifecycle needs. */
export interface SlackMessage {
  readonly channel: string;
  readonly ts: string;
  readonly raw: SlackApiResponse;
}

export interface SlackPostMessageRequest {
  readonly channel: string;
  readonly thread_ts?: string | undefined;
  readonly blocks: ReadonlyArray<SlackBlock>;
  readonly text?: string | undefined;
}

export interface SlackUpdateRequest {
  readonly channel: string;
  readonly ts: string;
  readonly blocks: ReadonlyArray<SlackBlock>;
  readonly text?: string | undefined;
}

/** The minimal Web API surface the Slack target uses. */
export interface SlackWebClientShape {
  readonly chat: {
    postMessage(request: SlackPostMessageRequest): Effect.Effect<SlackApiResponse, SlackError>;
    update(request: SlackUpdateRequest): Effect.Effect<SlackApiResponse, SlackError>;
  };
}

export interface MessageRenderOptions {
  /** Post the rendered message as a thread reply. Defaults to true. */
  readonly replyInThread?: boolean;
  readonly unmountAfter?: Duration.Input | undefined;
  /** Durable timers attached to the mounted component. */
  readonly timers?: ReadonlyArray<TimerOptions<unknown>> | undefined;
}
