import { createEffectActor, send, waitFor } from "@xstate/effect";
import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { sessionModel } from "./index";

/**
 * Proves the declared XState machine can be hosted by `@xstate/effect` as a
 * scoped Effect actor. Production code still reads the pure table, so this test
 * is the compatibility guard between the two representations.
 */
describe("@xstate/effect hosts the session machine", () => {
  it.effect("moves pending -> active -> closed -> gone", () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(sessionModel);

      yield* send(actor, { type: "stateStored" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("active"), {
        timeout: "1 second",
      });

      yield* send(actor, { type: "close" });
      yield* waitFor(actor, (snapshot) => snapshot.matches("closed"), {
        timeout: "1 second",
      });

      yield* send(actor, { type: "sweep" });
      const gone = yield* waitFor(actor, (snapshot) => snapshot.matches("gone"), {
        timeout: "1 second",
      });

      return gone.matches("gone");
    }).pipe(
      Effect.scoped,
      Effect.tap((states) => Effect.sync(() => expect(states).toBe(true))),
    ),
  );
});
