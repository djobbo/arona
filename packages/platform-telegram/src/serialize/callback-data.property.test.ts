import fc from "fast-check";
import { Result } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { MAX_CALLBACK_DATA_BYTES, decodeCallbackData, encodeCallbackData } from "./callback-data";

/**
 * The callback encoding is algebraic: `decode` inverts `encode`, and any value
 * that decodes re-encodes to the same string. These properties are what make
 * a button pressed on an old message route to the same handler.
 */

const rootArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,16}$/);
const keyArb = fc.stringMatching(/^[A-Za-z0-9_.:-]{1,30}$/);

describe("callback data", () => {
  it("round-trips valid parts through encode and decode", () => {
    fc.assert(
      fc.property(rootArb, keyArb, (root, key) => {
        const encoded = encodeCallbackData({ root, key });
        expect(Result.isSuccess(encoded)).toBe(true);
        if (Result.isFailure(encoded)) return;
        expect(decodeCallbackData(encoded.success)).toEqual({ root, key });
      }),
    );
  });

  it("keeps every encoded value inside Telegram's 64-byte limit", () => {
    fc.assert(
      fc.property(rootArb, keyArb, (root, key) => {
        const encoded = encodeCallbackData({ root, key });
        if (Result.isFailure(encoded)) return;
        expect(new TextEncoder().encode(encoded.success).length).toBeLessThanOrEqual(
          MAX_CALLBACK_DATA_BYTES,
        );
      }),
    );
  });

  it("re-encodes any decoded value to exactly the same string", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const decoded = decodeCallbackData(value);
        if (decoded === undefined) return true;
        const encoded = encodeCallbackData(decoded);
        return Result.isSuccess(encoded) && encoded.success === value;
      }),
    );
  });

  it("answers undefined for foreign or malformed data", () => {
    for (const value of [
      undefined,
      null,
      "",
      "not-arona",
      "tg1",
      "tg1.",
      "tg1.test.",
      "tg2.test.a",
      "tg1.spaces in root.a0",
      "tg1.test.slash/key",
      "tg1.test.".padEnd(MAX_CALLBACK_DATA_BYTES + 1, "a"),
    ]) {
      expect(decodeCallbackData(value)).toBeUndefined();
    }
  });

  it("accepts exactly 64 bytes and rejects one byte more", () => {
    // "tg1." (4) + root (16) + "." (1) + key (43) = 64.
    const atLimit = encodeCallbackData({ root: "r".repeat(16), key: "k".repeat(43) });
    expect(Result.isSuccess(atLimit)).toBe(true);
    if (Result.isSuccess(atLimit)) {
      expect(new TextEncoder().encode(atLimit.success).length).toBe(MAX_CALLBACK_DATA_BYTES);
      expect(decodeCallbackData(atLimit.success)).toEqual({
        root: "r".repeat(16),
        key: "k".repeat(43),
      });
    }

    const overLimit = encodeCallbackData({ root: "r".repeat(16), key: "k".repeat(44) });
    expect(Result.isFailure(overLimit)).toBe(true);
    if (Result.isFailure(overLimit)) {
      expect(overLimit.failure.message).toContain(`Telegram allows ${MAX_CALLBACK_DATA_BYTES}`);
      expect(overLimit.failure.lengthBytes).toBe(MAX_CALLBACK_DATA_BYTES + 1);
    }
  });

  it("rejects parts outside the documented alphabet", () => {
    for (const parts of [
      { root: "has space", key: "a0" },
      { root: "root", key: "has space" },
      { root: "", key: "a0" },
      { root: "root", key: "" },
      { root: "r".repeat(17), key: "a0" },
    ]) {
      expect(Result.isFailure(encodeCallbackData(parts))).toBe(true);
    }
  });

  it("round-trips a session interaction id, dots included", () => {
    const key = "ar1.0123456789abcdef.1.a0";
    const encoded = encodeCallbackData({ root: "abc", key });
    expect(Result.isSuccess(encoded)).toBe(true);
    if (Result.isSuccess(encoded)) {
      expect(decodeCallbackData(encoded.success)).toEqual({ root: "abc", key });
    }
  });
});
