import type { SessionMessageRef } from "@arona/core";
import { Effect, Schema } from "effect";
import { AgentChannelError } from "./errors";
import {
  AgentCapabilities,
  AgentPresentation,
  AgentPlatform,
  capabilitiesFor,
} from "./presentation";

/** What a channel needs to open a new agent message. */
export const AgentOpenInput = Schema.Struct({
  sessionId: Schema.String,
  title: Schema.String,
  presentation: AgentPresentation,
});
export type AgentOpenInput = typeof AgentOpenInput.Type;

/**
 * The platform side of a run: open one durable message and repaint it.
 *
 * Implementations live with the platform integration, not in the runtime, so
 * the session never imports a wire. `@arona/agent/discord` and
 * `@arona/agent/slack` supply the block renderers a channel sends.
 */
export interface AgentChannelShape {
  readonly platform: AgentPlatform;
  readonly capabilities: AgentCapabilities;
  /** Posts the first rendering and returns the platform message reference. */
  open(input: AgentOpenInput): Effect.Effect<SessionMessageRef, AgentChannelError>;
  /** Replaces the message contents with the latest presentation. */
  update(
    message: SessionMessageRef,
    presentation: AgentPresentation,
  ): Effect.Effect<void, AgentChannelError>;
}

export interface AgentChannelOptions {
  readonly platform: AgentPlatform;
  readonly open: AgentChannelShape["open"];
  readonly update: AgentChannelShape["update"];
}

/** Builds a channel and attaches that platform's declared capabilities. */
export const makeChannel = (options: AgentChannelOptions): AgentChannelShape => ({
  platform: options.platform,
  capabilities: capabilitiesFor(options.platform),
  open: options.open,
  update: options.update,
});

/** A tagged error helper for channel implementations. */
export const channelError = (
  platform: AgentPlatform,
  message: string,
  cause?: unknown,
): AgentChannelError =>
  new AgentChannelError({
    platform,
    message,
    ...(cause === undefined ? {} : { cause }),
  });

/** Short constructors for composition roots and tests. */
export const AgentChannel = {
  make: makeChannel,
  capabilities: capabilitiesFor,
  error: channelError,
} as const;
