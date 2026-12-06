import { SessionStoreError } from "@arona/core";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { probe } from "./health";

describe("health probe", () => {
  it("reports ok when the store round-trip succeeds", async () => {
    await expect(probe("arona-bot", Effect.void)).resolves.toEqual({
      status: 200,
      body: { status: "ok", service: "arona-bot" },
    });
  });

  it("reports unavailable when the store round-trip fails", async () => {
    const failure = Effect.fail(new SessionStoreError({ message: "database is gone" }));
    await expect(probe("arona-bot", failure)).resolves.toEqual({
      status: 503,
      body: { status: "unavailable", service: "arona-bot" },
    });
  });
});
