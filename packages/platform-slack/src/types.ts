import type { Effect } from "effect";
import type { Duration } from "effect";
import type { TimerOptions } from "@arona/core";
import type { KnownBlock, ModalView } from "@slack/types";
import type {
  SlackApiResponse,
  SlackError,
  SlackViewClosedPayload,
  SlackViewStateValue,
  SlackViewSubmissionPayload,
} from "./transport";
import type { SlackActionPayload } from "./transport";

export {
  SlackCommandPayload,
  SlackOptionsPayload,
  SlackViewClosedPayload,
  SlackViewSubmissionPayload,
} from "./transport";

export type {
  SlackActionPayload,
  SlackApiResponse,
  SlackCommandBody,
  SlackInteractionPayload,
  SlackView,
  SlackViewStateValue,
} from "./transport";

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

/** A Slack modal view. */
export type SlackModalView = ModalView;

/** An opened Slack view request, as consumed by `views.open`. */
export interface SlackOpenViewRequest {
  readonly triggerId: string;
  readonly view: SlackModalView;
}

/** The minimal Web API surface the Slack target uses. */
export interface SlackWebClientShape {
  readonly chat: {
    postMessage(request: SlackPostMessageRequest): Effect.Effect<SlackApiResponse, SlackError>;
    update(request: SlackUpdateRequest): Effect.Effect<SlackApiResponse, SlackError>;
  };
  readonly views: {
    open(request: {
      readonly trigger_id: string;
      readonly view: SlackModalView;
    }): Effect.Effect<SlackApiResponse, SlackError>;
  };
}

/** A confirmation dialog attached to a button or overflow menu. */
export interface ConfirmOptions {
  /** The dialog title. Defaults to "Are you sure?". */
  readonly title?: string | undefined;
  readonly text: string;
  /** The confirm button label. Defaults to "Confirm". */
  readonly confirm?: string | undefined;
  /** The deny button label. Defaults to "Cancel". */
  readonly deny?: string | undefined;
  readonly style?: "primary" | "danger" | undefined;
}

/** The submitted modal values, keyed by each input's action id. */
export type SlackModalValues = Readonly<Record<string, SlackViewStateValue>>;

/** The payload a Slack modal `onSubmit` handler receives. */
export interface SlackModalSubmitPayload {
  readonly payload: SlackViewSubmissionPayload;
  readonly values: SlackModalValues;
}

/** The payload a Slack modal `onClose` handler receives. */
export interface SlackModalClosePayload {
  readonly payload: SlackViewClosedPayload;
}

export interface MessageRenderOptions {
  /** Post the rendered message as a thread reply. Defaults to true. */
  readonly replyInThread?: boolean;
  readonly unmountAfter?: Duration.Input | undefined;
  /** Durable timers attached to the mounted component. */
  readonly timers?: ReadonlyArray<TimerOptions<unknown>> | undefined;
}
