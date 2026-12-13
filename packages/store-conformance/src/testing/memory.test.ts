import { MemoryStore } from "@arona/core";
import { Effect } from "effect";
import { describeStoreConformance, describeStoreConformanceAgainst } from "../index.ts";

/**
 * The kit's own smoke test: run every contract check against the in-memory
 * reference store. If the kit and the reference store disagree, the problem is
 * the kit, not an adapter.
 */
describeStoreConformance("@arona/store-conformance/memory", {
  open: (clock) => Effect.map(MemoryStore.make(clock), (store) => ({ store })),
  numRuns: 20,
});

/**
 * Two independent memory stores prove the multi-candidate path without a
 * second adapter: each gets the shared checks, and both diff against the
 * reference in one property test.
 */
describeStoreConformanceAgainst("@arona/store-conformance/memory-pair", {
  candidates: [
    { label: "left", open: (clock) => Effect.map(MemoryStore.make(clock), (store) => ({ store })) },
    {
      label: "right",
      open: (clock) => Effect.map(MemoryStore.make(clock), (store) => ({ store })),
    },
  ],
  numRuns: 10,
});
