import { Schema } from "effect";

/** One Slack event, preserving unknown fields. */
export const SlackEventSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    channel: Schema.optional(Schema.String),
    ts: Schema.optional(Schema.String),
    thread_ts: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String),
    subtype: Schema.optional(Schema.String),
    bot_id: Schema.optional(Schema.String),
    user: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** One block action, preserving unknown fields. */
const SlackActionSchema = Schema.StructWithRest(
  Schema.Struct({
    action_id: Schema.String,
    type: Schema.String,
    block_id: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The fields every interaction body shares. */
const interactionFields = {
  actions: Schema.optional(Schema.Array(SlackActionSchema)),
  user: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      username: Schema.optional(Schema.String),
    }),
  ),
  channel: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      name: Schema.optional(Schema.String),
    }),
  ),
  message: Schema.optional(
    Schema.StructWithRest(
      Schema.Struct({
        ts: Schema.String,
        thread_ts: Schema.optional(Schema.String),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  ),
  trigger_id: Schema.optional(Schema.String),
} as const;

/** One submitted view value, preserving element-specific fields. */
export const SlackViewStateValueSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    value: Schema.optional(Schema.NullOr(Schema.String)),
    selected_option: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          value: Schema.optional(Schema.String),
        }),
      ),
    ),
    selected_options: Schema.optional(
      Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            value: Schema.optional(Schema.String),
          }),
        ),
      ),
    ),
    selected_date: Schema.optional(Schema.NullOr(Schema.String)),
    selected_time: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The submitted state of a modal view. */
export const SlackViewSchema = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.optional(Schema.String),
    callback_id: Schema.optional(Schema.String),
    state: Schema.optional(
      Schema.StructWithRest(
        Schema.Struct({
          values: Schema.optional(
            Schema.Record(Schema.String, Schema.Record(Schema.String, SlackViewStateValueSchema)),
          ),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts for a block action. */
export const SlackBlockActionBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("block_actions"),
    ...interactionFields,
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts for a view submission. */
export const SlackViewSubmissionBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("view_submission"),
    ...interactionFields,
    view: Schema.optional(SlackViewSchema),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts when a view closes. */
export const SlackViewClosedBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("view_closed"),
    ...interactionFields,
    view: Schema.optional(SlackViewSchema),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts for external-select options. */
export const SlackBlockSuggestionBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("block_suggestion"),
    ...interactionFields,
    action_id: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts for a slash command. */
export const SlackCommandBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("slash_command"),
    command: Schema.String,
    text: Schema.String,
    trigger_id: Schema.optional(Schema.String),
    response_url: Schema.optional(Schema.String),
    user_id: Schema.optional(Schema.String),
    channel_id: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** Any decoded interaction body. */
export const SlackInteractionBodySchema = Schema.Union([
  SlackBlockActionBodySchema,
  SlackViewSubmissionBodySchema,
  SlackViewClosedBodySchema,
  SlackBlockSuggestionBodySchema,
]);

/** A Socket Mode frame. */
export const SlackEnvelopeSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    envelope_id: Schema.optional(Schema.String),
    payload: Schema.optional(Schema.Unknown),
    reason: Schema.optional(Schema.String),
    accepts_response_payload: Schema.optional(Schema.Boolean),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** A Web API answer, preserving any method-specific fields. */
export const SlackApiResponseSchema = Schema.StructWithRest(
  Schema.Struct({
    ok: Schema.Boolean,
    error: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    channel: Schema.optional(Schema.String),
    ts: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** A decoded Events API or Interactivity request body. */
export const SlackHttpPayloadSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    challenge: Schema.optional(Schema.String),
    event: Schema.optional(Schema.Unknown),
    command: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/* Decoded wire types ------------------------------------------------------- */

export type SlackViewStateValue = typeof SlackViewStateValueSchema.Type;
export type SlackView = typeof SlackViewSchema.Type;
export type SlackViewSubmissionBody = typeof SlackViewSubmissionBodySchema.Type;
export type SlackViewClosedBody = typeof SlackViewClosedBodySchema.Type;
export type SlackBlockSuggestionBody = typeof SlackBlockSuggestionBodySchema.Type;
export type SlackCommandBody = typeof SlackCommandBodySchema.Type;
export type SlackBlockActionBody = typeof SlackBlockActionBodySchema.Type;
