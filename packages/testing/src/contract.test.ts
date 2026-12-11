import { MemoryStore } from "@arona/core";
import { storeContract, transportCapabilityContract } from "./contract";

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

storeContract({
  name: "memory",
  makeStore: (clock) => MemoryStore.make(clock),
});
