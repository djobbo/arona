import { Cause, Clock, Effect, Exit, Schema } from "effect";
import { describeError, withSpan } from "@arona/core";
import { InspectorStore, type InspectorStoreError } from "./store";

/** Options for {@link observe}. */
export interface ObserveOptions {
  /** Span name, for example `counter.interaction`. */
  readonly name: string;
  readonly sessionId?: string | undefined;
  readonly component?: string | undefined;
  readonly platform?: string | undefined;
  readonly interactionId?: string | undefined;
  /** Extra low-cardinality span attributes, recorded redacted. */
  readonly attributes?: Readonly<Record<string, Schema.Json>> | undefined;
}

const recordSafely = (
  record: Effect.Effect<void, InspectorStoreError, InspectorStore>,
): Effect.Effect<void, never, InspectorStore> =>
  record.pipe(
    Effect.catch((error) => Effect.logWarning("Inspector could not record an event", error)),
  );

/**
 * Traces an Effect with the core `withSpan` span tree and records inspector
 * events from the same execution.
 *
 * The operation keeps its original error channel. A latency event is always
 * recorded after the span ends; a failure also records one error event before
 * the original cause is re-raised. No second span tree is created: this is the
 * same Arona telemetry span, with the inspector store as an additional result
 * sink.
 */
export const observe = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: ObserveOptions,
): Effect.Effect<A, E, R | InspectorStore> =>
  Effect.gen(function* () {
    const store = yield* InspectorStore;
    const startedAt = yield* Clock.currentTimeMillis;
    const exit = yield* Effect.exit(
      withSpan(
        effect,
        options.name,
        options.attributes === undefined ? {} : { attributes: options.attributes },
      ),
    );
    const endedAt = yield* Clock.currentTimeMillis;
    const durationMs = Math.max(0, endedAt - startedAt);

    yield* recordSafely(
      store.record({
        kind: "latency",
        timestamp: startedAt,
        durationMs,
        outcome: Exit.isSuccess(exit) ? "ok" : "error",
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        ...(options.component === undefined ? {} : { component: options.component }),
        ...(options.platform === undefined ? {} : { platform: options.platform }),
        ...(options.interactionId === undefined ? {} : { interactionId: options.interactionId }),
        ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
      }),
    );

    if (Exit.isFailure(exit)) {
      const errorCode = describeError(Cause.squash(exit.cause));
      yield* recordSafely(
        store.record({
          kind: "error",
          timestamp: endedAt,
          errorCode,
          message: `${options.name} failed`,
          ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
          ...(options.component === undefined ? {} : { component: options.component }),
          ...(options.platform === undefined ? {} : { platform: options.platform }),
          ...(options.interactionId === undefined ? {} : { interactionId: options.interactionId }),
        }),
      );
      return yield* Effect.failCause(exit.cause);
    }

    return exit.value;
  });
