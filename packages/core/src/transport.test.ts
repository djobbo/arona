import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { requireCapability } from "./transport";

const capabilities = {
  pushEvents: false,
  sendMessage: true,
} as const;

const facade = { mode: "custom", capabilities } as const;

describe("transport capabilities", () => {
  it("fails with a typed error when a capability is missing", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* Effect.flip(requireCapability(facade, "pushEvents"));
        expect(error._tag).toBe("TransportUnsupportedError");
        expect(error.capability).toBe("pushEvents");
        expect(error.mode).toBe("custom");
        expect(error.code).toBe("transport/unsupported");
      }),
    ));

  it("succeeds when the capability exists", () =>
    Effect.runPromise(requireCapability(facade, "sendMessage")));
});
