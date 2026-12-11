import { Schema } from "effect";

/**
 * Stable codes for testing failures.
 *
 * Tests assert on behaviour, not on message text. The code is the machine
 * identity, the message is for the person reading the failure.
 */
export const TestingErrorCode = {
  assertion: "testing/assertion",
  snapshot: "testing/snapshot",
  timeline: "testing/timeline",
  replay: "testing/replay",
  unsupported: "testing/unsupported",
} as const;

export type TestingErrorCode = (typeof TestingErrorCode)[keyof typeof TestingErrorCode];

/** A harness assertion failed. */
export class HarnessAssertionError extends Schema.TaggedError<
  HarnessAssertionError,
  { readonly brand: unique symbol }
>()("HarnessAssertionError", {
  message: Schema.String,
  expected: Schema.Json,
  actual: Schema.Json,
  code: Schema.optional(Schema.String),
}) {}

/** A platform payload differed from the expected snapshot. */
export class SnapshotMismatchError extends Schema.TaggedError<
  SnapshotMismatchError,
  { readonly brand: unique symbol }
>()("SnapshotMismatchError", {
  message: Schema.String,
  diff: Schema.String,
  expected: Schema.Json,
  actual: Schema.Json,
  code: Schema.optional(Schema.String),
}) {}

/** A recorded timeline could not be encoded or decoded. */
export class TimelineError extends Schema.TaggedError<
  TimelineError,
  { readonly brand: unique symbol }
>()("TimelineError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  code: Schema.optional(Schema.String),
}) {}

/** Replay reached an event it could not dispatch. */
export class ReplayError extends Schema.TaggedError<
  ReplayError,
  { readonly brand: unique symbol }
>()("ReplayError", {
  message: Schema.String,
  event: Schema.Json,
  code: Schema.optional(Schema.String),
}) {}

/** A harness cannot dispatch this interaction on this platform. */
export class UnsupportedInteractionError extends Schema.TaggedError<
  UnsupportedInteractionError,
  { readonly brand: unique symbol }
>()("UnsupportedInteractionError", {
  message: Schema.String,
  platform: Schema.String,
  interaction: Schema.Json,
  code: Schema.optional(Schema.String),
}) {}

export const assertionError = (
  message: string,
  expected: Schema.Json,
  actual: Schema.Json,
): HarnessAssertionError =>
  new HarnessAssertionError({
    message,
    expected,
    actual,
    code: TestingErrorCode.assertion,
  });

export const snapshotMismatch = (
  message: string,
  diff: string,
  expected: Schema.Json,
  actual: Schema.Json,
): SnapshotMismatchError =>
  new SnapshotMismatchError({
    message,
    diff,
    expected,
    actual,
    code: TestingErrorCode.snapshot,
  });

export const timelineError = (message: string, cause?: unknown): TimelineError =>
  new TimelineError({
    message,
    ...(cause === undefined ? {} : { cause }),
    code: TestingErrorCode.timeline,
  });

export const replayError = (message: string, event: Schema.Json): ReplayError =>
  new ReplayError({
    message,
    event,
    code: TestingErrorCode.replay,
  });

export const unsupportedInteraction = (
  platform: string,
  interaction: Schema.Json,
  message: string,
): UnsupportedInteractionError =>
  new UnsupportedInteractionError({
    message,
    platform,
    interaction,
    code: TestingErrorCode.unsupported,
  });
