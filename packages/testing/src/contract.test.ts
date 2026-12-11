import { Effect } from "effect";
import { describeStoreConformance, transportCapabilityContract } from "./contract";
import { makeFakeSessionStore } from "./session-store";

const capabilities = { send: true, edit: true, modal: false, upload: false } as const;

transportCapabilityContract({
  name: "contract-fixture",
  cases: [
    {
      mode: "gateway",
      capabilities,
      supported: ["send", "edit"],
      unsupported: ["modal", "upload"],
    },
  ],
});

describeStoreConformance("fake session store", {
  open: (clock) =>
    makeFakeSessionStore({
      clock: {
        now: Effect.sync(clock),
        current: clock,
        advance: () => Effect.void,
        set: () => Effect.void,
      },
    }).pipe(Effect.map((fake) => ({ store: fake.store }))),
  numRuns: 20,
});
