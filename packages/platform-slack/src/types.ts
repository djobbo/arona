import type {
  SlackActionMiddlewareArgs,
  SlackCommandMiddlewareArgs,
  SlackViewMiddlewareArgs,
} from "@slack/bolt";
import type { ViewSubmitAction, ViewStateValue } from "@slack/bolt";
import type { Duration, Effect } from "effect";
import type { KnownBlock, ModalView } from "@slack/types";
import type { ChatPostMessageResponse, ChatUpdateResponse } from "@slack/web-api";
import type { SlackClientError } from "./client";

/** A Slack message event as received from Bolt. */
export type SlackMessageEvent =
  import("@slack/bolt").SlackEventMiddlewareArgs<"message">["message"];

/** The part of a Slack message the renderer replies to. */
export interface SlackMessageRef {
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string;
}

/** The payload a Slack button handler receives. */
export type SlackActionPayload = SlackActionMiddlewareArgs;

/** The payload a Slack modal handler receives for a view submission. */
export type SlackViewSubmissionPayload = SlackViewMiddlewareArgs<ViewSubmitAction>;

/** Either interaction a rendered Slack root can route. */
export type SlackInteractionPayload = SlackActionPayload | SlackViewSubmissionPayload;

/** The submitted modal values, keyed by each input's action id. */
export type SlackModalValues = Readonly<Record<string, ViewStateValue>>;

/** The payload a Slack modal `onSubmit` handler receives. */
export interface SlackModalSubmitPayload {
  readonly payload: SlackViewSubmissionPayload;
  readonly values: SlackModalValues;
}

/** The payload a Slack slash command handler receives. */
export type SlackCommandPayload = SlackCommandMiddlewareArgs;

/** A confirmation dialog attached to a button or overflow menu. */
export interface ConfirmOptions {
  /** The dialog title. Defaults to "Are you sure?". */
  readonly title?: string;
  readonly text: string;
  /** The confirm button label. Defaults to "Confirm". */
  readonly confirm?: string;
  /** The deny button label. Defaults to "Cancel". */
  readonly deny?: string;
  readonly style?: "primary" | "danger";
}

/** A Slack Block Kit block. */
export type SlackBlock = KnownBlock;

/** A Slack modal view. */
export type SlackModalView = ModalView;

/** An opened Slack view request, as consumed by `views.open`. */
export interface SlackOpenViewRequest {
  readonly triggerId: string;
  readonly view: SlackModalView;
}

/** The subset of a Slack message the message lifecycle needs. */
export interface SlackMessage {
  readonly channel: string;
  readonly ts: string;
  readonly raw: ChatPostMessageResponse;
}

/** The minimal Web API surface the Slack target uses. */
export interface SlackWebClientShape {
  readonly chat: {
    postMessage(request: SlackPostMessageRequest): Effect.Effect<ChatPostMessageResponse, unknown>;
    update(request: SlackUpdateRequest): Effect.Effect<ChatUpdateResponse, unknown>;
  };
  readonly views: {
    open(request: SlackOpenViewArguments): Effect.Effect<unknown, SlackClientError>;
  };
}

export interface SlackPostMessageRequest {
  readonly channel: string;
  readonly thread_ts?: string;
  readonly blocks: KnownBlock[];
  readonly text?: string;
}

export interface SlackUpdateRequest {
  readonly channel: string;
  readonly ts: string;
  readonly blocks: KnownBlock[];
  readonly text?: string;
}

/** The raw arguments for `views.open`. */
export interface SlackOpenViewArguments {
  readonly trigger_id: string;
  readonly view: SlackModalView;
}

export interface MessageRenderOptions {
  /** Post the rendered message as a thread reply. Defaults to true. */
  readonly replyInThread?: boolean;
  readonly unmountAfter?: Duration.Input | undefined;
}
