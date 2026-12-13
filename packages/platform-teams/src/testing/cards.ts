import type { AdaptiveCard, CardAction } from "../card";
import type { TeamsActivity } from "../transport/types";

/** The Adaptive Card in a message activity, if it has one. */
export const cardOf = (activity: TeamsActivity | undefined): AdaptiveCard | undefined =>
  activity?.attachments?.[0]?.content;

/** The card-level actions. */
export const actionsOf = (card: AdaptiveCard | undefined): ReadonlyArray<CardAction> =>
  card?.actions ?? [];

/** Every action id in document order. */
export const actionIdsOf = (card: AdaptiveCard | undefined): ReadonlyArray<string> =>
  actionsOf(card).flatMap((action) => (action.id === undefined ? [] : [action.id]));

/** The action with this id, if the card has one. */
export const findAction = (
  card: AdaptiveCard | undefined,
  actionId: string,
): CardAction | undefined => actionsOf(card).find((action) => action.id === actionId);
