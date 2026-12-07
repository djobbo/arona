import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { requireCapability } from "./transport";

const capabilities = {
  pushEvents: false,
  sendMessage: true,
} as const;

const facade = { mode: "custom", capabilities } as const;

describe("transport capabilities", () => {
  it.effect("fails with a typed error when a capability is missing", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(requireCapability(facade, "pushEvents"));
      expect(error._tag).toBe("TransportUnsupportedError");
      expect(error.capability).toBe("pushEvents");
      expect(error.mode).toBe("custom");
      expect(error.code).toBe("transport/unsupported");
    }),
  );

  it.effect("succeeds when the capability exists", () => requireCapability(facade, "sendMessage"));
});
