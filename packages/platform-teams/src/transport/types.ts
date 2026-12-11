import { Schema, type Effect, type Option } from "effect";
import type { AdaptiveCard } from "../card";
import type { TeamsTransportError } from "./errors";

/** One Adaptive Card attachment in a Teams message activity. */
export interface TeamsAdaptiveCardAttachment {
  readonly contentType: "application/vnd.microsoft.card.adaptive";
  readonly content: AdaptiveCard;
}

/** A Teams message activity carrying an Adaptive Card. */
export interface TeamsActivity {
  readonly type: "message";
  readonly text?: string | undefined;
  readonly summary?: string | undefined;
  readonly attachments?: ReadonlyArray<TeamsAdaptiveCardAttachment> | undefined;
}

/** The activity id Teams assigns after a create or update. */
export interface TeamsResourceResponse {
  readonly id: string;
}

/** A Bot Framework conversation reference. */
export interface TeamsConversationReference {
  readonly activityId?: string | undefined;
  readonly user?:
    | {
        readonly id: string;
        readonly name?: string | undefined;
        readonly aadObjectId?: string | undefined;
      }
    | undefined;
  readonly bot?:
    | {
        readonly id: string;
        readonly name?: string | undefined;
      }
    | undefined;
  readonly conversation: {
    readonly id: string;
    readonly name?: string | undefined;
    readonly tenantId?: string | undefined;
    readonly conversationType?: string | undefined;
    readonly isGroup?: boolean | undefined;
  };
  readonly channelId: string;
  readonly serviceUrl: string;
  readonly locale?: string | undefined;
}

/** The action object inside an `adaptiveCard/action` invoke. */
export interface AdaptiveCardActionInvoke {
  readonly type?: string | undefined;
  readonly id?: string | undefined;
  readonly verb?: string | undefined;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

/** A decoded `adaptiveCard/action` invoke activity. */
export interface AdaptiveCardInvoke {
  readonly type: "invoke";
  readonly name: "adaptiveCard/action";
  readonly value: {
    readonly action: AdaptiveCardActionInvoke;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

/** An invoke plus the response effect the host acknowledges. */
export interface TeamsInvokePayload {
  readonly action: AdaptiveCardActionInvoke;
  readonly activity: AdaptiveCardInvoke;
  readonly ack: Effect.Effect<void, TeamsTransportError>;
}

/** The Teams message Arona created. */
export interface TeamsMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly serviceUrl: string;
  readonly activity: TeamsActivity;
}

/** The typed schemas for the invoke shape Teams posts. */
export const AdaptiveCardActionInvokeSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
    verb: Schema.optional(Schema.String),
    data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** The full invoke activity Bot Framework delivers. */
export const AdaptiveCardInvokeSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.Literal("invoke"),
    name: Schema.Literal("adaptiveCard/action"),
    value: Schema.StructWithRest(
      Schema.Struct({ action: AdaptiveCardActionInvokeSchema }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

/** Decodes an invoke activity, or returns `undefined` for another shape. */
export const decodeAdaptiveCardInvoke = (
  value: unknown,
): Option.Option<AdaptiveCardInvoke> =>
  Schema.decodeUnknownOption(AdaptiveCardInvokeSchema)(value);

/** Pairs a decoded invoke with the response effect the host acknowledges. */
export const makeTeamsInvokePayload = (
  activity: AdaptiveCardInvoke,
  ack: Effect.Effect<void, TeamsTransportError>,
): TeamsInvokePayload => ({ action: activity.value.action, activity, ack });
