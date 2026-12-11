import type { AdaptiveCard } from "./card";
import type { TeamsInvokePayload, TeamsMessage } from "./transport/types";

/** The card plus its stable identity, as carried by a message target. */
export interface TeamsCardSnapshot {
  readonly card: AdaptiveCard;
  /** Stable for an unchanged tree; used to skip duplicate edits. */
  readonly cardId: string;
}

export type { TeamsInvokePayload, TeamsMessage };
