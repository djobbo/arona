import { CodedErrorFields } from "@arona/core";
import { Schema } from "effect";

/** Stable error codes the playground API and CLI surface. */
export const PlaygroundErrorCode = {
  entry: "playground/invalid-entry",
  duplicateScenario: "playground/duplicate-scenario",
  scenario: "playground/scenario-not-found",
  notRendered: "playground/not-rendered",
  control: "playground/unknown-control",
  props: "playground/invalid-props",
  render: "playground/render-failed",
  dispatch: "playground/dispatch-failed",
  server: "playground/server-failed",
  request: "playground/invalid-request",
} as const;

export type PlaygroundErrorCodeValue =
  (typeof PlaygroundErrorCode)[keyof typeof PlaygroundErrorCode];

/** A playground operation failed with a stable code and a repair hint. */
export class PlaygroundError extends Schema.TaggedError<
  PlaygroundError,
  { readonly brand: unique symbol }
>()("PlaygroundError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
  ...CodedErrorFields,
}) {}

/** Creates a playground error. */
export const playgroundError = (
  operation: string,
  message: string,
  cause: unknown,
  options: {
    readonly code?: PlaygroundErrorCodeValue | undefined;
    readonly repair?: string | undefined;
  } = {},
): PlaygroundError =>
  new PlaygroundError({
    operation,
    message,
    cause,
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.repair === undefined ? {} : { repair: options.repair }),
  });
