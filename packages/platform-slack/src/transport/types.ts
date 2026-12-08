import type { Effect } from "effect";
import type { SlackError } from "./errors";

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

/** The body Slack posts for an interaction. */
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
  readonly [key: string]: unknown;
}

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
