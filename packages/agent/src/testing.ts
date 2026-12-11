import type { SessionMessageRef } from "@arona/core";
import { Effect } from "effect";
import type { AgentChannelShape, AgentOpenInput } from "./channel";
import { AgentChannelError } from "./errors";
import { capabilitiesFor, type AgentPlatform, type AgentPresentation } from "./presentation";

/** An in-memory channel that records every presentation it receives. */
export interface RecordingChannel extends AgentChannelShape {
  /** Every `open` call, in order. */
  readonly opened: ReadonlyArray<AgentOpenInput>;
  /** Every repaint, in order. */
  readonly updated: ReadonlyArray<AgentPresentation>;
}

export interface RecordingChannelOptions {
  /** Fail the first `open`, to test session cleanup. */
  readonly failOpen?: boolean;
  /** Fail every `update`, to test a partial write. */
  readonly failUpdate?: boolean;
}

/**
 * A fake channel for tests, examples and local development.
 *
 * It never touches a network. `opened` and `updated` are live arrays, so a
 * test can assert exactly what the runtime would have sent.
 */
export const recordingChannel = (
  platform: AgentPlatform = "discord",
  options: RecordingChannelOptions = {},
): RecordingChannel => {
  const opened: Array<AgentOpenInput> = [];
  const updated: Array<AgentPresentation> = [];
  const fail = (message: string): AgentChannelError => new AgentChannelError({ platform, message });

  return {
    platform,
    capabilities: capabilitiesFor(platform),
    opened,
    updated,
    open: (input) =>
      options.failOpen === true
        ? Effect.fail(fail("The fake channel was told to fail open"))
        : Effect.sync(() => {
            opened.push(input);
            return { id: `agent-message-${input.sessionId}` } satisfies SessionMessageRef;
          }),
    update: (_message, presentation) =>
      options.failUpdate === true
        ? Effect.fail(fail("The fake channel was told to fail update"))
        : Effect.sync(() => {
            updated.push(presentation);
          }),
  };
};
