import { describe, expect, it } from "@effect/vitest";
import { encodeInteractionId, parseInteractionId } from "./schema";

const longSessionId = "a".repeat(65);
const longKey = "k".repeat(201);

describe("interaction id bounds", () => {
  it("round-trips an id made by the host", () => {
    const encoded = encodeInteractionId("abc123", 41, "a0");
    expect(parseInteractionId(encoded)).toEqual({ sessionId: "abc123", version: 41, key: "a0" });
  });

  it("keeps explicit custom ids with dots and unicode as the key", () => {
    expect(parseInteractionId(encodeInteractionId("session", 0, "menu.open.v2"))).toEqual({
      sessionId: "session",
      version: 0,
      key: "menu.open.v2",
    });
    expect(parseInteractionId(encodeInteractionId("session", 0, "é"))).toEqual({
      sessionId: "session",
      version: 0,
      key: "é",
    });
  });

  it("rejects an oversized session id before it reaches a store", () => {
    expect(parseInteractionId(`ar1.${longSessionId}.0.a0`)).toBeUndefined();
  });

  it("rejects an oversized node key before it reaches a map lookup", () => {
    expect(parseInteractionId(`ar1.session.0.${longKey}`)).toBeUndefined();
  });

  it("rejects an empty key and a foreign id", () => {
    expect(parseInteractionId("ar1.session.0.")).toBeUndefined();
    expect(parseInteractionId("my.button")).toBeUndefined();
  });

  it("rejects an oversized version field", () => {
    expect(parseInteractionId(`ar1.session.${"9".repeat(12)}.a0`)).toBeUndefined();
  });

  it("refuses to encode parts the parser would reject", () => {
    expect(() => encodeInteractionId("a.b", 0, "key")).toThrow("Session id");
    expect(() => encodeInteractionId(longSessionId, 0, "key")).toThrow("Session id");
    expect(() => encodeInteractionId("session", 0, longKey)).toThrow("Interaction key");
    expect(() => encodeInteractionId("session", 1.5, "key")).toThrow("version");
    expect(() => encodeInteractionId("session", -1, "key")).toThrow("version");
  });
});
