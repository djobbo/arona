import { MemoryStore } from "@arona/core";
import { Effect } from "effect";
import { describeStoreConformance } from "../index.ts";

/**
 * The kit's own smoke test: run every contract check against the in-memory
 * reference store. If the kit and the reference store disagree, the problem is
 * the kit, not an adapter.
 */
describeStoreConformance("@arona/store-conformance/memory", {
  open: (clock) => Effect.map(MemoryStore.make(clock), (store) => ({ store })),
  numRuns: 20,
});
