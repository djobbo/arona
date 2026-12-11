import { Context, type Effect } from "effect";
import type { BaseTransport } from "@arona/core";
import type { TeamsTransportError } from "./errors";
import type {
  TeamsActivity,
  TeamsConversationReference,
  TeamsResourceResponse,
} from "./types";

/** The wire modes the Teams transport ships. */
export type TeamsTransportMode = "fake" | "http";

/**
 * Teams transport capabilities.
 *
 * The table lives beside the implementations so `@arona/core` never needs to
 * know Teams modes or features.
 */
export interface TeamsTransportCapabilities {
  readonly [capability: string]: boolean;
  readonly sendMessage: boolean;
  readonly editMessage: boolean;
  readonly adaptiveCards: boolean;
  readonly inputValues: boolean;
  readonly invokeActions: boolean;
  readonly attachments: boolean;
}

export const teamsTransportCapabilities = {
  fake: {
    sendMessage: true,
    editMessage: true,
    adaptiveCards: true,
    inputValues: true,
    invokeActions: true,
    attachments: true,
  },
  http: {
    sendMessage: true,
    editMessage: true,
    adaptiveCards: true,
    inputValues: true,
    invokeActions: true,
    attachments: true,
  },
} as const satisfies Record<TeamsTransportMode, TeamsTransportCapabilities>;

/** The Bot Framework operations the renderer needs. */
export interface TeamsTransportShape
  extends BaseTransport<TeamsTransportMode, TeamsTransportCapabilities> {
  /** Creates a message activity in the conversation. */
  sendActivity(
    reference: TeamsConversationReference,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse, TeamsTransportError>;
  /** Replaces one message activity in place. */
  updateActivity(
    reference: TeamsConversationReference,
    activityId: string,
    activity: TeamsActivity,
  ): Effect.Effect<TeamsResourceResponse, TeamsTransportError>;
}

/** A Teams transport as an Effect service. */
export class TeamsTransport extends Context.Service<TeamsTransport, TeamsTransportShape>()(
  "@arona/platform-teams/transport/TeamsTransport",
) {}
