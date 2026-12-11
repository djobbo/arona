import type { Effect } from "effect";
import { Data } from "effect";
import type { SlackError } from "./errors";
import type {
  SlackBlockSuggestionBody,
  SlackCommandBody,
  SlackView,
  SlackViewClosedBody,
  SlackViewStateValue,
  SlackViewSubmissionBody,
} from "./schema";

/**
 * Slack wire types owned by this transport package.
 *
 * They are structural, not re-exports of Bolt or `@slack/web-api`. The adapter
 * can therefore keep rendering Block Kit without pulling either SDK into the
 * runtime.
 */

/** One Slack event from an `events_api` envelope. */
export interface SlackEvent {
  readonly type: string;
  readonly [key: string]: unknown;
}

/** A Slack message event. */
export interface SlackMessageEvent extends SlackEvent {
  readonly type: "message";
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
  readonly text?: string | undefined;
  readonly subtype?: string | undefined;
  readonly bot_id?: string | undefined;
  readonly user?: string | undefined;
}

/** The action object inside a block action. */
export interface SlackAction {
  readonly action_id: string;
  readonly type: string;
  readonly block_id?: string | undefined;
  readonly value?: string | undefined;
  readonly [key: string]: unknown;
}

/** The body Slack posts for a block action. */
export interface SlackActionBody {
  readonly type: string;
  readonly actions?: ReadonlyArray<SlackAction> | undefined;
  readonly user?: { readonly id: string; readonly username?: string | undefined } | undefined;
  readonly channel?: { readonly id: string; readonly name?: string | undefined } | undefined;
  readonly message?:
    | {
        readonly ts: string;
        readonly thread_ts?: string | undefined;
        readonly [key: string]: unknown;
      }
    | undefined;
  readonly trigger_id?: string | undefined;
  readonly [key: string]: unknown;
}

/** One submitted value from a modal view. */
export type { SlackViewStateValue };

/** The state Slack sends back for one submitted view. */
export type SlackViewState = {
  readonly values?: Readonly<Record<string, Readonly<Record<string, SlackViewStateValue>>>>;
  readonly [key: string]: unknown;
};

/** A modal view as Slack reports it on submit or close. */
export type { SlackView };

/** A view submission body. */
export type { SlackViewSubmissionBody };

/** A view closed body. */
export type { SlackViewClosedBody };

/** An external-select options request. */
export type { SlackBlockSuggestionBody };

/** A slash command body, delivered over Socket Mode or HTTP. */
export type { SlackCommandBody };

/**
 * A block action delivered to Arona.
 *
 * `ack` is an Effect rather than a Promise: acknowledging is a socket write,
 * so it belongs to the transport's typed error model.
 */
export interface SlackActionPayload {
  readonly action: SlackAction;
  readonly body: SlackActionBody;
  readonly payload: SlackAction;
  readonly ack: Effect.Effect<void, SlackError>;
}

/** A `view_submission` delivered to Arona. */
export class SlackViewSubmissionPayload extends Data.TaggedClass("view_submission")<{
  readonly body: SlackViewSubmissionBody;
  /** The submitted view, including its state. */
  readonly payload: SlackView;
  readonly ack: Effect.Effect<void, SlackError>;
}> {}

/** A `view_closed` delivered to Arona. */
export class SlackViewClosedPayload extends Data.TaggedClass("view_closed")<{
  readonly body: SlackViewClosedBody;
  readonly payload: SlackView;
  readonly ack: Effect.Effect<void, SlackError>;
}> {}

/** An external-select options request delivered to Arona. */
export class SlackOptionsPayload extends Data.TaggedClass("options")<{
  readonly body: SlackBlockSuggestionBody;
  readonly ack: Effect.Effect<void, SlackError>;
}> {}

/** A slash command delivered to Arona. */
export class SlackCommandPayload extends Data.TaggedClass("slash_command")<{
  readonly command: string;
  readonly text: string;
  readonly body: SlackCommandBody;
  readonly ack: Effect.Effect<void, SlackError>;
}> {}

/** Any interaction a Slack transport can deliver. */
export type SlackInteractionPayload =
  | SlackActionPayload
  | SlackViewSubmissionPayload
  | SlackViewClosedPayload
  | SlackOptionsPayload
  | SlackCommandPayload;

/** Whether an interaction is a block action. */
export const isSlackActionPayload = (
  payload: SlackInteractionPayload,
): payload is SlackActionPayload => "action" in payload;

/** A Block Kit block. The adapter supplies `KnownBlock` values structurally. */
export type SlackBlock = { readonly type: string };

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

/** The raw arguments for `views.open`. */
export interface SlackOpenViewArguments {
  readonly trigger_id: string;
  readonly view: object;
}

/** The subset of a Web API answer Arona reads. */
export interface SlackApiResponse {
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly url?: string | undefined;
  readonly channel?: string | undefined;
  readonly ts?: string | undefined;
  readonly [key: string]: unknown;
}

/** The parts of a message Arona replies to. */
export interface SlackMessageRef {
  readonly channel: string;
  readonly ts: string;
  readonly thread_ts?: string | undefined;
}

/** A raw Socket Mode frame. */
export interface SlackEnvelope {
  readonly type: string;
  readonly envelope_id?: string | undefined;
  readonly payload?: unknown;
  readonly reason?: string | undefined;
  readonly accepts_response_payload?: boolean | undefined;
}
