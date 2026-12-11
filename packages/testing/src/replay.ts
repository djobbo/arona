import { Effect, Schema } from "effect";
import { replayError, ReplayError } from "./error";
import { InteractionDescriptor } from "./interaction";
import type { InteractionEvent, Timeline, TimelineEvent } from "./recorder";
import { canonicalize, diffSnapshots, stableSnapshot } from "./snapshot";
import { jsonOf } from "./json";

/** What a replay target must be able to do. */
export interface ReplayOptions<E, R> {
  /** Dispatches one decoded interaction. */
  readonly dispatch: (interaction: InteractionDescriptor) => Effect.Effect<void, E, R>;
  /** Advances a fake or test clock by `millis`. */
  readonly advance: (millis: number) => Effect.Effect<void, E, R>;
}

export interface ReplayReport {
  readonly interactions: number;
  readonly clockSteps: number;
}

const decodeInteraction = (
  event: InteractionEvent,
): Effect.Effect<InteractionDescriptor, ReplayError> =>
  Schema.decodeUnknownEffect(InteractionDescriptor)(event.interaction).pipe(
    Effect.mapError(() =>
      replayError("The recorded interaction is not a known descriptor", event.interaction),
    ),
  );

/**
 * Replays only the causes in a timeline: interactions and clock steps.
 *
 * Sends and edits are observations, so a replay compares them after the fact
 * instead of trying to force them. Events run in sequence order, which makes a
 * replay independent of how the original fibers were scheduled.
 */
export const replayTimeline = <E, R>(
  timeline: Timeline,
  options: ReplayOptions<E, R>,
): Effect.Effect<ReplayReport, E | ReplayError, R> =>
  Effect.gen(function* () {
    const ordered = [...timeline.events].sort((left, right) => left.seq - right.seq);
    let interactions = 0;
    let clockSteps = 0;
    for (const event of ordered) {
      switch (event._tag) {
        case "Interaction": {
          const interaction = yield* decodeInteraction(event);
          yield* options.dispatch(interaction);
          interactions += 1;
          break;
        }
        case "Clock": {
          yield* options.advance(event.advancedBy);
          clockSteps += 1;
          break;
        }
        case "Mount":
        case "Send":
        case "Edit":
          break;
      }
    }
    return { interactions, clockSteps };
  });

/** The comparable part of a timeline: causes, observations, and stable ids. */
export interface ComparableEvent {
  readonly tag: TimelineEvent["_tag"];
  readonly platform: string | null;
  readonly payload: Schema.Json;
}

/**
 * Removes sequence numbers and clock times and stabilizes platform ids.
 *
 * Two runs of the same scenario produce the same comparable timeline even when
 * session ids, message ids, and timestamps differ.
 */
export const comparableTimeline = (timeline: Timeline): ReadonlyArray<ComparableEvent> =>
  [...timeline.events]
    .sort((left, right) => left.seq - right.seq)
    .map((event): ComparableEvent => {
      switch (event._tag) {
        case "Mount":
          return {
            tag: "Mount",
            platform: event.platform,
            payload: canonicalize(
              stableSnapshot({ component: event.component, props: event.props }),
            ),
          };
        case "Send":
        case "Edit":
          return {
            tag: event._tag,
            platform: event.platform,
            payload: canonicalize(stableSnapshot(event.payload)),
          };
        case "Interaction":
          return {
            tag: "Interaction",
            platform: event.platform,
            payload: canonicalize(stableSnapshot(event.interaction)),
          };
        case "Clock":
          return {
            tag: "Clock",
            platform: null,
            payload: canonicalize(stableSnapshot({ advancedBy: event.advancedBy })),
          };
      }
    });

/** A readable diff between the observed timelines of a recording and a replay. */
export const timelineDiff = (recorded: Timeline, replayed: Timeline): string =>
  diffSnapshots(
    jsonOf({ events: comparableTimeline(recorded) }),
    jsonOf({ events: comparableTimeline(replayed) }),
  );

/** Fails with a `ReplayError` when a replay diverged from its recording. */
export const expectTimelineMatch = (
  recorded: Timeline,
  replayed: Timeline,
): Effect.Effect<void, ReplayError> => {
  const expected = structuredClone(comparableTimeline(recorded));
  const actual = structuredClone(comparableTimeline(replayed));
  if (JSON.stringify(expected) === JSON.stringify(actual)) return Effect.void;
  return Effect.fail(
    replayError(
      `Replay diverged from the recording:\n${timelineDiff(recorded, replayed)}`,
      jsonOf(expected),
    ),
  );
};
