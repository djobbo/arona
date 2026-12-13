import { storeError } from "@arona/core";
import { describeStoreConformance } from "@arona/store-conformance";
import { Effect } from "effect";
import { make, migrate, open } from "../sqlite.ts";

/**
 * The SQLite store is the second consumer of the conformance kit.
 *
 * It runs against `:memory:`, so the suite is hermetic and fast; the PostgreSQL
 * package runs the same checks against a real server in CI.
 */
describeStoreConformance("@arona/store-sqlite", {
  open: (clock) =>
    Effect.gen(function* () {
      const client = yield* open(":memory:");
      yield* migrate(client);
      return {
        store: make(client, clock),
        reset: client`DELETE FROM arona_message_sessions`.pipe(
          Effect.asVoid,
          Effect.mapError((cause) => storeError("Could not reset the session table", cause)),
        ),
      };
    }),
  numRuns: 20,
});
