/**
 * The update step shared by every kit adapter.
 *
 * A pure component transition returns the next model and any events to emit.
 * The platform `$` object owns the actual set/emit methods; this helper keeps
 * the branch in one place so Discord and Slack cannot drift.
 */
export interface Decision<Model, Event> {
  readonly model: Model;
  readonly events: ReadonlyArray<Event>;
}

export interface DecisionContext<Model, Event, Step> {
  readonly model: Model;
  set(model: Model): { emit(...events: Event[]): Step };
}

export const commit = <Model, Event, Step>(
  $: DecisionContext<Model, Event, Step>,
  next: Decision<Model, Event>,
): Model | Step => (next.events.length === 0 ? next.model : $.set(next.model).emit(...next.events));
