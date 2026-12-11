import { Schema } from "effect";

/** The MIME type Bot Framework uses for an Adaptive Card attachment. */
export const ADAPTIVE_CARD_CONTENT_TYPE = "application/vnd.microsoft.card.adaptive";

/** The public schema URL that Adaptive Card renderers expect. */
export const ADAPTIVE_CARD_SCHEMA_URL = "http://adaptivecards.io/schemas/adaptive-card.json";

/** The Adaptive Card version Arona emits. */
export const ADAPTIVE_CARD_VERSION = "1.5";

const OptionalId = Schema.optional(Schema.String);

/** A run of text. */
export const TextBlockSchema = Schema.Struct({
  type: Schema.Literal("TextBlock"),
  id: OptionalId,
  text: Schema.String,
  wrap: Schema.optional(Schema.Boolean),
  size: Schema.optional(
    Schema.Literals(["Small", "Default", "Medium", "Large", "ExtraLarge"]),
  ),
  weight: Schema.optional(Schema.Literals(["Lighter", "Default", "Bolder"])),
  color: Schema.optional(
    Schema.Literals(["Default", "Dark", "Light", "Accent", "Good", "Warning", "Attention"]),
  ),
  isSubtle: Schema.optional(Schema.Boolean),
});

/** One name/value row inside a fact set. */
export const FactSchema = Schema.Struct({
  title: Schema.String,
  value: Schema.String,
});

/** A two-column list of short facts. */
export const FactSetSchema = Schema.Struct({
  type: Schema.Literal("FactSet"),
  id: OptionalId,
  facts: Schema.Array(FactSchema),
});

/** A remote image. */
export const ImageSchema = Schema.Struct({
  type: Schema.Literal("Image"),
  id: OptionalId,
  url: Schema.String,
  altText: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Literals(["Auto", "Stretch", "Small", "Medium", "Large"])),
  style: Schema.optional(Schema.Literals(["Default", "Person"])),
});

/** A single-line or multi-line text input. */
export const InputTextSchema = Schema.Struct({
  type: Schema.Literal("Input.Text"),
  id: Schema.String,
  label: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  isMultiline: Schema.optional(Schema.Boolean),
  isRequired: Schema.optional(Schema.Boolean),
  maxLength: Schema.optional(Schema.Finite),
});

/** A numeric input. */
export const InputNumberSchema = Schema.Struct({
  type: Schema.Literal("Input.Number"),
  id: Schema.String,
  label: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Finite),
  isRequired: Schema.optional(Schema.Boolean),
  min: Schema.optional(Schema.Finite),
  max: Schema.optional(Schema.Finite),
});

/** A date input. */
export const InputDateSchema = Schema.Struct({
  type: Schema.Literal("Input.Date"),
  id: Schema.String,
  label: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  isRequired: Schema.optional(Schema.Boolean),
  min: Schema.optional(Schema.String),
  max: Schema.optional(Schema.String),
});

/** A time input. */
export const InputTimeSchema = Schema.Struct({
  type: Schema.Literal("Input.Time"),
  id: Schema.String,
  label: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  isRequired: Schema.optional(Schema.Boolean),
  min: Schema.optional(Schema.String),
  max: Schema.optional(Schema.String),
});

/** A boolean toggle. */
export const InputToggleSchema = Schema.Struct({
  type: Schema.Literal("Input.Toggle"),
  id: Schema.String,
  title: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  valueOn: Schema.optional(Schema.String),
  valueOff: Schema.optional(Schema.String),
  isRequired: Schema.optional(Schema.Boolean),
});

/** Every body element Arona can emit. */
export const CardElementSchema = Schema.Union([
  TextBlockSchema,
  FactSetSchema,
  ImageSchema,
  InputTextSchema,
  InputNumberSchema,
  InputDateSchema,
  InputTimeSchema,
  InputToggleSchema,
]);

/** An Action.Execute button. Teams routes it as an `adaptiveCard/action` invoke. */
export const ExecuteActionSchema = Schema.Struct({
  type: Schema.Literal("Action.Execute"),
  id: OptionalId,
  title: Schema.String,
  verb: Schema.optional(Schema.String),
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  isEnabled: Schema.optional(Schema.Boolean),
});

/** An Action.Submit button for receivers that read message activities. */
export const SubmitActionSchema = Schema.Struct({
  type: Schema.Literal("Action.Submit"),
  id: OptionalId,
  title: Schema.String,
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  isEnabled: Schema.optional(Schema.Boolean),
});

/** An Action.OpenUrl button. */
export const OpenUrlActionSchema = Schema.Struct({
  type: Schema.Literal("Action.OpenUrl"),
  id: OptionalId,
  title: Schema.String,
  url: Schema.String,
  isEnabled: Schema.optional(Schema.Boolean),
});

/** Every card action Arona can emit. */
export const CardActionSchema = Schema.Union([
  ExecuteActionSchema,
  SubmitActionSchema,
  OpenUrlActionSchema,
]);

/** A complete Adaptive Card payload. */
export const AdaptiveCardSchema = Schema.Struct({
  type: Schema.Literal("AdaptiveCard"),
  version: Schema.String,
  $schema: Schema.optional(Schema.String),
  fallbackText: Schema.optional(Schema.String),
  body: Schema.optional(Schema.Array(CardElementSchema)),
  actions: Schema.optional(Schema.Array(CardActionSchema)),
});

export type TextBlock = typeof TextBlockSchema.Type;
export type Fact = typeof FactSchema.Type;
export type FactSet = typeof FactSetSchema.Type;
export type Image = typeof ImageSchema.Type;
export type InputText = typeof InputTextSchema.Type;
export type InputNumber = typeof InputNumberSchema.Type;
export type InputDate = typeof InputDateSchema.Type;
export type InputTime = typeof InputTimeSchema.Type;
export type InputToggle = typeof InputToggleSchema.Type;
export type CardElement = typeof CardElementSchema.Type;
export type ExecuteAction = typeof ExecuteActionSchema.Type;
export type SubmitAction = typeof SubmitActionSchema.Type;
export type OpenUrlAction = typeof OpenUrlActionSchema.Type;
export type CardAction = typeof CardActionSchema.Type;
export type AdaptiveCard = typeof AdaptiveCardSchema.Type;
