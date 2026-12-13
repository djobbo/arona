import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { REDACTED, makeRedactor, redactEvent, redactJson, redactText } from "./redaction";
import { InspectorEvent } from "./schema";

describe("redaction", () => {
  it("removes token-shaped strings while preserving the prefix", () => {
    const text = redactText(
      "Authorization: Bearer supersecretvalue123 and xoxb-1234567890-abcdefghij",
    );
    expect(text).toContain(`Bearer ${REDACTED}`);
    expect(text).toContain(REDACTED);
    expect(text).not.toContain("supersecretvalue123");
    expect(text).not.toContain("xoxb-1234567890-abcdefghij");
  });

  it("redacts JWTs, Discord tokens, GitHub tokens, AWS keys and private keys", () => {
    const text = redactText(
      [
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
        "discord MTAwMDAwMDAwMDAwMDAwMDAw.GA7xYz.abcdefghijklmnopqrstuvwxyz0",
        "github ghp_abcdefghijklmnopqrstuvwxyz123456",
        "aws AKIAIOSFODNN7EXAMPLE",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
      ].join(" "),
    );
    expect(text).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(text).not.toContain("MTAwMDAwMDAwMDAwMDAwMDAw");
    expect(text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz123456");
    expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(text).not.toContain("MIIEowIBAAKCAQEA");
    expect(text).toContain(REDACTED);
  });

  it("redacts camelCase secret names and modern token shapes", () => {
    const value = redactJson({
      secretKey: "sk-secret",
      apiKeyId: "AKIA-visible",
      passwordHash: "hash",
      tokenValue: "token",
      nested: { apiKey: "abc" },
    });
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain("sk-secret");
    expect(serialized).not.toContain("AKIA-visible");
    expect((value as Record<string, unknown>)["passwordHash"]).toBe(REDACTED);
    expect((value as Record<string, unknown>)["tokenValue"]).toBe(REDACTED);
    expect(serialized).not.toContain('"abc"');

    const text = redactText(
      [
        "openai sk-proj-abcdefghijklmnopqrstuvwxyz123456",
        "stripe sk_live_abcdefghijklmnopqrstuvwx",
        "password=hunter2",
        "Authorization: Basic dXNlcjpwYXNzd29yZA==",
        "https://hooks.slack.com/services/T000/B000/XXXX",
      ].join(" "),
    );
    expect(text).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz123456");
    expect(text).not.toContain("sk_live_abcdefghijklmnopqrstuvwx");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("dXNlcjpwYXNzd29yZA==");
    expect(text).not.toContain("hooks.slack.com/services/T000");
  });

  it("does not let __proto__ define the redacted object prototype", () => {
    const value = redactJson(JSON.parse('{"__proto__":{"polluted":"yes"}}') as never);
    expect((value as { polluted?: string }).polluted).toBeUndefined();
  });

  it("redacts sensitive keys recursively and keeps ordinary fields", () => {
    const value = redactJson({
      sessionId: "s1",
      prompt: "hello",
      password: "hunter2",
      nested: {
        apiKey: "abc123",
        refreshToken: "refresh-value",
        component: "Counter",
      },
      headers: { authorization: "Bearer abcdefghijklmnop", accept: "application/json" },
      list: [{ secret: "one" }, "plain"],
    });
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("abc123");
    expect(serialized).not.toContain("refresh-value");
    expect(serialized).not.toContain("abcdefghijklmnop");
    expect(serialized).toContain('"sessionId":"s1"');
    expect(serialized).toContain('"prompt":"hello"');
    expect(serialized).toContain('"component":"Counter"');
    expect(serialized).toContain('"accept":"application/json"');
    expect(serialized).toContain(REDACTED);
  });

  it("supports extra keys and a custom replacement", () => {
    const serialized = JSON.stringify(
      redactJson(
        { note: "private", password: "also-private", keep: true },
        { keys: ["note"], replacement: "***" },
      ),
    );
    expect(serialized).not.toContain("private");
    expect(serialized).toContain("***");
    expect(serialized).toContain('"keep":true');
  });

  it("redacts event message, attributes and payload without touching ids", () => {
    const event = Schema.decodeSync(InspectorEvent)({
      id: "event-1",
      kind: "error",
      timestamp: 1,
      sessionId: "s1",
      component: "Counter",
      message: "token xoxp-1234567890-secret leaked",
      attributes: {
        "http.request.header.authorization": "plain-secret-value",
        "http.request.header.x-api-key": "key-value",
        region: "eu",
      },
      payload: { token: "abc", prompt: "hello" },
    });
    const redacted = redactEvent(event);
    const serialized = JSON.stringify(redacted);
    expect(redacted.id).toBe("event-1");
    expect(redacted.sessionId).toBe("s1");
    expect(serialized).not.toContain("xoxp-1234567890-secret");
    expect(serialized).not.toContain("plain-secret-value");
    expect(serialized).not.toContain("key-value");
    expect(serialized).not.toContain('"token":"abc"');
    expect(serialized).toContain('"region":"eu"');
    expect(serialized).toContain('"prompt":"hello"');
    expect(serialized).toContain(REDACTED);
  });

  it("compiles one reusable redactor", () => {
    const redact = makeRedactor({ keys: ["note"] });
    const event = Schema.decodeSync(InspectorEvent)({
      id: "event-2",
      kind: "interaction",
      timestamp: 2,
      payload: { note: "private", prompt: "hello" },
    });
    const serialized = JSON.stringify(redact(event));
    expect(serialized).not.toContain("private");
    expect(serialized).toContain('"prompt":"hello"');
  });
});
