import { describeStoreConformance } from "@arona/store-conformance";
import { Effect } from "effect";
import { make } from "../store";
import { makeFakeDynamo } from "./fake";

/**
 * The shared kit owns the lifecycle, paging, wall-clock and differential
 * checks. Omitting `reset` makes the kit reopen the fake for each generated
 * sequence, so no state leaks between property runs.
 */
describeStoreConformance("@arona/store-dynamodb", {
  open: (clock) =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      return { store: make(fake.dynamo, { clock }) };
    }),
  numRuns: 40,
});
