import { Effect, Layer, Schema } from "effect";
import { Digest } from "effect/crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Audit from "./audit.ts";

const policy = (paths: ReadonlyArray<string>, mask?: string): Audit.RedactionPolicy =>
  new Audit.RedactionPolicy({
    paths,
    ...(mask === undefined ? {} : { mask }),
  });

const details: Schema.Json = {
  email: "alice@example.com",
  credentials: { token: "secret-token", user: "alice" },
  items: [{ token: "secret-item", label: "first" }],
};

describe("audit redaction", () => {
  it("redacts nested paths and wildcard array entries without mutating input", () => {
    const result = Audit.redact(policy(["credentials.token", "items.*.token"]), details);
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({
        email: Schema.String,
        credentials: Schema.Struct({ token: Schema.String, user: Schema.String }),
        items: Schema.Array(Schema.Struct({ token: Schema.String, label: Schema.String })),
      }),
    )(result.value);

    expect(decoded.email).toBe("alice@example.com");
    expect(decoded.credentials.token).toBe(Audit.DEFAULT_REDACTION_MASK);
    expect(decoded.credentials.user).toBe("alice");
    expect(decoded.items[0]?.token).toBe(Audit.DEFAULT_REDACTION_MASK);
    expect(decoded.items[0]?.label).toBe("first");
    expect(result.paths).toEqual(["credentials.token", "items.0.token"]);

    expect(details).toEqual({
      email: "alice@example.com",
      credentials: { token: "secret-token", user: "alice" },
      items: [{ token: "secret-item", label: "first" }],
    });
  });

  it("supports a custom mask and leaves unmatched paths alone", () => {
    const result = Audit.redact(policy(["email"], "***"), details);
    const decoded = Schema.decodeUnknownSync(Schema.Struct({ email: Schema.String }))(result.value);
    expect(decoded.email).toBe("***");
    expect(JSON.stringify(result.value)).toContain("secret-token");
    expect(result.paths).toEqual(["email"]);
  });

  it.effect("redacts before hashing and records the redacted paths", () => {
    const redaction = policy(["credentials.token", "email"]);
    const scoped = Audit.AuditLog.layer({ redaction }).pipe(Layer.provide(Digest.layerWebCrypto));

    return Effect.gen(function* () {
      const log = yield* Audit.AuditLog;
      const record = yield* log.append(
        new Audit.AuditEvent({
          actor: new Audit.AuditActor({ id: "alice", kind: "user" }),
          action: "audit.read",
          resource: "tenant/acme/audit",
          outcome: "allow",
          details,
          id: "redacted-event",
          occurredAt: 1_700_000_000_000,
        }),
      );

      expect(record.redactedPaths).toEqual(["credentials.token", "email"]);
      const encoded = JSON.stringify(record.details);
      expect(encoded).toContain(Audit.DEFAULT_REDACTION_MASK);
      expect(encoded).not.toContain("secret-token");
      expect(encoded).not.toContain("alice@example.com");
      expect((yield* log.verify).valid).toBe(true);
      expect(yield* log.exportLog()).not.toContain("secret-token");
    }).pipe(Effect.provide(scoped));
  });
});
