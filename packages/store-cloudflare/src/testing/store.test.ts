import { describe, expect, it } from "@effect/vitest";
import { make as makeKV } from "../kv";
import { MemoryKV } from "./fakes";

describe("@arona/store-cloudflare", () => {
  it("tags KV as eventually consistent", () => {
    expect(makeKV(new MemoryKV()).consistency).toBe("eventual");
  });
});
