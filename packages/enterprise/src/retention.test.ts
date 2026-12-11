import { describe, expect, it } from "@effect/vitest";
import * as Retention from "./retention.ts";

const rule = (
  dataClass: "public" | "internal" | "confidential" | "personal" | "secret",
  maxAgeDays: number,
  action: "delete" | "anonymize",
): Retention.RetentionRule => new Retention.RetentionRule({ dataClass, maxAgeDays, action });

const record = (
  id: string,
  dataClass: "public" | "internal" | "confidential" | "personal" | "secret",
  createdAt: number,
): Retention.RetentionRecord => new Retention.RetentionRecord({ id, dataClass, createdAt });

const NOW = 1_700_000_000_000;
const DAY = Retention.MILLIS_PER_DAY;
const policy = new Retention.RetentionPolicy({
  rules: [
    rule("confidential", 7, "delete"),
    rule("personal", 30, "anonymize"),
    rule("secret", 0, "delete"),
  ],
});

describe("retention policy", () => {
  it("expires records past their data-class maximum age", () => {
    const decision = Retention.retentionDecision(
      policy,
      record("old", "confidential", NOW - 8 * DAY),
      NOW,
    );
    Retention.RetentionDecision.$match(decision, {
      Retain: () => {
        throw new Error("expected an expiry");
      },
      Expire: ({ rule: matched, ageDays }) => {
        expect(matched.action).toBe("delete");
        expect(ageDays).toBe(8);
      },
    });
  });

  it("retains records inside the window and unknown data classes", () => {
    const recent = Retention.retentionDecision(
      policy,
      record("recent", "confidential", NOW - 3 * DAY),
      NOW,
    );
    Retention.RetentionDecision.$match(recent, {
      Retain: ({ reason }) => {
        expect(reason).toBe("within_retention");
      },
      Expire: () => {
        throw new Error("expected retention");
      },
    });

    const unknown = Retention.retentionDecision(
      policy,
      record("public", "public", NOW - 10_000 * DAY),
      NOW,
    );
    Retention.RetentionDecision.$match(unknown, {
      Retain: ({ reason }) => {
        expect(reason).toBe("no_rule");
      },
      Expire: () => {
        throw new Error("expected retention");
      },
    });
  });

  it("treats a zero-day rule as immediate expiry", () => {
    const decision = Retention.retentionDecision(policy, record("secret", "secret", NOW), NOW);
    expect(
      Retention.RetentionDecision.$match(decision, {
        Retain: () => "retain",
        Expire: ({ ageDays }) => `expire:${ageDays}`,
      }),
    ).toBe("expire:0");
  });

  it("groups records by the action a sweep should take", () => {
    const sweep = Retention.sweepRetention(
      policy,
      [
        record("keep", "confidential", NOW - DAY),
        record("delete", "confidential", NOW - 10 * DAY),
        record("anonymize", "personal", NOW - 40 * DAY),
        record("missing", "public", NOW - 40 * DAY),
      ],
      NOW,
    );
    expect(sweep.retained.map((item) => item.id)).toEqual(["keep", "missing"]);
    expect(sweep.delete.map((item) => item.id)).toEqual(["delete"]);
    expect(sweep.anonymize.map((item) => item.id)).toEqual(["anonymize"]);
  });
});
