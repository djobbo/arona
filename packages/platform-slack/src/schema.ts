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
export const SlackActionSchema = Schema.StructWithRest(
  Schema.Struct({
    action_id: Schema.String,
    type: Schema.String,
    block_id: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The body Slack posts for an interaction. */
export const SlackActionBodySchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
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
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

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
