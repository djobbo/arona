import { Schema } from "effect";

/**
 * Typed failures raised by the authoring surface.
 *
 * Every error carries enough text for an MCP client to explain the failure to
 * a model without a second round trip. None of them carry a cause that the
 * caller cannot print.
 */

/** A spec decoded structurally but violated an Arona or platform rule. */
export class SpecInvalid extends Schema.TaggedError<
  SpecInvalid,
  { readonly brand: unique symbol }
>()("SpecInvalid", {
  /** JSON path of the offending field, such as `options[2].value`. */
  path: Schema.String,
  message: Schema.String,
  /** A concrete edit that would make the spec valid. */
  hint: Schema.String,
}) {}

/** A handler sketch that the migration table does not recognise. */
export class SketchUnsupported extends Schema.TaggedError<
  SketchUnsupported,
  { readonly brand: unique symbol }
>()("SketchUnsupported", {
  framework: Schema.String,
  message: Schema.String,
  hints: Schema.Array(Schema.String),
}) {}

/** A payload that is not the shape its platform explains. */
export class PayloadUnsupported extends Schema.TaggedError<
  PayloadUnsupported,
  { readonly brand: unique symbol }
>()("PayloadUnsupported", {
  platform: Schema.String,
  message: Schema.String,
}) {}

/** The optional code model could not be reached. */
export class ModelUnavailable extends Schema.TaggedError<
  ModelUnavailable,
  { readonly brand: unique symbol }
>()("ModelUnavailable", {
  model: Schema.String,
  message: Schema.String,
}) {}

/** The optional code model answered with text that fails strict validation. */
export class ModelOutputInvalid extends Schema.TaggedError<
  ModelOutputInvalid,
  { readonly brand: unique symbol }
>()("ModelOutputInvalid", {
  model: Schema.String,
  task: Schema.String,
  message: Schema.String,
}) {}

/** A tool name that the registry does not know. */
export class ToolNotFound extends Schema.TaggedError<
  ToolNotFound,
  { readonly brand: unique symbol }
>()("ToolNotFound", {
  tool: Schema.String,
  available: Schema.Array(Schema.String),
}) {}

/** Tool input that failed its declared schema. */
export class ToolInputInvalid extends Schema.TaggedError<
  ToolInputInvalid,
  { readonly brand: unique symbol }
>()("ToolInputInvalid", {
  tool: Schema.String,
  message: Schema.String,
}) {}

/** Domain failures that a tool handler may raise. */
export type ToolFailure = SpecInvalid | SketchUnsupported | PayloadUnsupported;

/** Every failure the dispatcher can return. */
export type ToolError = ToolNotFound | ToolInputInvalid | ToolFailure;
