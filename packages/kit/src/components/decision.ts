/**
 * A pure update result: the next Model plus any events to report upward.
 *
 * Specs return a Decision so the same transition can be property-tested
 * without an Effect runtime, and each platform's component only has to turn
 * the events into a `Step`.
 */
export interface Decision<Model, Event> {
  readonly model: Model;
  readonly events: ReadonlyArray<Event>;
}

/** Builds a Decision, defaulting to no events. */
export const decide = <Model, Event = never>(
  model: Model,
  events: ReadonlyArray<Event> = [],
): Decision<Model, Event> => ({ model, events });
