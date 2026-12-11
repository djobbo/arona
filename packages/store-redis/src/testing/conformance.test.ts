import { describeStoreConformance } from "@arona/store-conformance";
import { Effect } from "effect";
import { make } from "../index";
import { makeFakeRedis } from "./fake";

/**
 * The shared kit owns the lifecycle, paging, wall-clock and differential
 * checks. Omitting `reset` makes the kit reopen the fake for each generated
 * sequence, so no state leaks between property runs.
 */
describeStoreConformance("@arona/store-redis", {
  open: (clock) =>
    Effect.gen(function* () {
      const client = yield* makeFakeRedis({ clock });
      return { store: make(client, { clock }) };
    }),
  numRuns: 40,
});
