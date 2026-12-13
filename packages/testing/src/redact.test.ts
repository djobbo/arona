import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { REDACTED, redactJson as runtimeRedactJson, redactText } from "@arona/core";
import { redactJson, redactTimeline } from "./redact";
import type { Timeline } from "./recorder";

interface SecretSample {
  readonly name: string;
  readonly text: string;
  readonly secret: string;
}

const tokenCorpus: ReadonlyArray<SecretSample> = [
  {
    name: "Discord token",
    text: "MTAwMDAwMDAwMDAwMDAwMDAw.GA7xYz.abcdefghijklmnopqrstuvwxyz0",
    secret: "MTAwMDAwMDAwMDAwMDAwMDAw.GA7xYz.abcdefghijklmnopqrstuvwxyz0",
  },
  {
    name: "Slack token",
    text: "xoxb-1234567890-abcdefghij",
    secret: "xoxb-1234567890-abcdefghij",
  },
  {
    name: "Telegram token",
    text: "110201543:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX",
    secret: "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX",
  },
  {
    name: "JWT",
    text: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    secret: "eyJhbGciOiJIUzI1NiJ9",
  },
  {
    name: "OpenAI project key",
    text: "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    secret: "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
  },
  {
    name: "Stripe key",
    text: "sk_live_abcdefghijklmnopqrstuvwx",
    secret: "sk_live_abcdefghijklmnopqrstuvwx",
  },
  {
    name: "AWS access key",
    text: "AKIAIOSFODNN7EXAMPLE",
    secret: "AKIAIOSFODNN7EXAMPLE",
  },
  {
    name: "Basic auth",
    text: "Authorization: Basic dXNlcjpwYXNzd29yZA==",
    secret: "dXNlcjpwYXNzd29yZA==",
  },
  {
    name: "Slack webhook",
    text: "https://hooks.slack.com/services/T000/B000/XXXX",
    secret: "https://hooks.slack.com/services/T000/B000/XXXX",
  },
  {
    name: "password assignment",
    text: "password=hunter2",
    secret: "hunter2",
  },
];

const tokenText = tokenCorpus.map((sample) => sample.text).join(" ");

describe("redaction corpus", () => {
  it("runtime redactor catches every token category", () => {
    const redacted = redactText(tokenText);
    for (const sample of tokenCorpus) {
      expect(redacted, sample.name).not.toContain(sample.secret);
    }
    expect(redacted).toContain(REDACTED);
  });

  it("fixture redactor catches every token category", () => {
    const redacted = JSON.stringify(redactJson({ content: tokenText }));
    for (const sample of tokenCorpus) {
      expect(redacted, sample.name).not.toContain(sample.secret);
    }
    expect(redacted).toContain(REDACTED);
  });

  it("both redactors catch camelCase secret keys", () => {
    const payload = {
      secretKey: "camel-secret",
      apiKey: "camel-api",
      refreshToken: "camel-refresh",
      passwordHash: "camel-hash",
      note: "keep-me",
    };
    for (const redacted of [runtimeRedactJson(payload), redactJson(payload)]) {
      const serialized = JSON.stringify(redacted);
      expect(serialized).not.toContain("camel-secret");
      expect(serialized).not.toContain("camel-api");
      expect(serialized).not.toContain("camel-refresh");
      expect(serialized).not.toContain("camel-hash");
      expect(serialized).toContain("keep-me");
    }
  });

  it("both redactors drop a __proto__ key", () => {
    const input = Schema.decodeUnknownSync(Schema.Json)(
      JSON.parse('{"__proto__":{"polluted":"yes"},"note":"visible"}'),
    );
    for (const redacted of [runtimeRedactJson(input), redactJson(input)]) {
      const serialized = JSON.stringify(redacted);
      expect(serialized).not.toContain("polluted");
      expect(serialized).toContain("visible");
    }
    expect(Object.getPrototypeOf({})).not.toHaveProperty("polluted");
  });

  it("fixture redactor still replaces exact literal values", () => {
    const redacted = redactJson({ content: "Count: 1", note: "safe" }, { values: ["Count: 1"] });
    expect(redacted).toEqual({ content: REDACTED, note: "safe" });
  });

  it("fixture redactor cleans tokens inside a recorded timeline", () => {
    const timeline: Timeline = {
      version: 1,
      events: [
        {
          _tag: "Send",
          seq: 0,
          at: 0,
          platform: "slack",
          payload: { content: "xoxb-1234567890-abcdefghij" },
        },
      ],
    };
    expect(JSON.stringify(redactTimeline(timeline))).not.toContain("xoxb-1234567890-abcdefghij");
  });
});
