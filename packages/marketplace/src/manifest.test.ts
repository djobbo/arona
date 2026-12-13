import { Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { decodeManifest, inspectManifest, manifestDependencies } from "./manifest";
import { manifestInput, makeManifest } from "./testing/fixtures";

const decode = (overrides: Readonly<Record<string, unknown>> = {}) =>
  Effect.runSync(Effect.exit(decodeManifest(manifestInput(overrides))));

const rejected = (overrides: Readonly<Record<string, unknown>>): boolean =>
  Exit.isFailure(decode(overrides));

describe("manifest validation", () => {
  it("decodes the baseline manifest", () => {
    const manifest = makeManifest();
    expect(manifest.name).toBe("@arona/counter");
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.permissions).toEqual(["interactions", "storage"]);
    expect(manifestDependencies(manifest)).toEqual({});
  });

  it("accepts every publishable kind", () => {
    for (const kind of ["component", "plugin", "template", "agency"]) {
      expect(Exit.isSuccess(decode({ kind })), kind).toBe(true);
    }
  });

  it("rejects unknown kinds and malformed names", () => {
    expect(rejected({ kind: "adapter" })).toBe(true);
    expect(rejected({ name: "Counter" })).toBe(true);
    expect(rejected({ name: "no spaces" })).toBe(true);
    expect(rejected({ name: "@/counter" })).toBe(true);
    expect(rejected({ name: "x".repeat(215) })).toBe(true);
  });

  it("rejects non-semver versions and compatibility ranges", () => {
    expect(rejected({ version: "1.2" })).toBe(true);
    expect(rejected({ version: "v1.2.3" })).toBe(true);
    expect(rejected({ compatibility: { arona: "one" } })).toBe(true);
    expect(rejected({ compatibility: { arona: ">=1 <" } })).toBe(true);
  });

  it("requires a sha256 integrity hash", () => {
    expect(rejected({ integrity: "sha256-abc" })).toBe(true);
    expect(rejected({ integrity: `md5-${"a".repeat(32)}` })).toBe(true);
    expect(rejected({ integrity: `sha256-${"A".repeat(64)}` })).toBe(true);
  });

  it("rejects duplicate permissions and duplicate keywords", () => {
    expect(rejected({ permissions: ["storage", "storage"] })).toBe(true);
    expect(rejected({ keywords: ["counter", "Counter"] })).toBe(true);
  });

  it("rejects entry paths that escape the package", () => {
    expect(rejected({ entry: "../evil.js" })).toBe(true);
    expect(rejected({ entry: "/etc/passwd" })).toBe(true);
    expect(rejected({ entry: "https://evil.example/x.js" })).toBe(true);
  });

  it("enforces pricing cross-field rules", () => {
    expect(
      rejected({
        pricing: { model: "free", currency: "USD", amountMinor: 100, revenueShareBps: 8000 },
      }),
    ).toBe(true);
    expect(
      rejected({
        pricing: {
          model: "subscription",
          currency: "USD",
          amountMinor: 500,
          revenueShareBps: 8000,
        },
      }),
    ).toBe(true);
    expect(
      rejected({
        pricing: {
          model: "one-time",
          currency: "USD",
          amountMinor: 500,
          interval: "month",
          revenueShareBps: 8000,
        },
      }),
    ).toBe(true);
    expect(
      rejected({
        pricing: { model: "free", currency: "usd", amountMinor: 0, revenueShareBps: 8000 },
      }),
    ).toBe(true);
    expect(
      rejected({
        pricing: { model: "free", currency: "USD", amountMinor: 0, revenueShareBps: 10_001 },
      }),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          pricing: {
            model: "subscription",
            currency: "EUR",
            amountMinor: 900,
            interval: "year",
            revenueShareBps: 7500,
          },
        }),
      ),
    ).toBe(true);
  });

  it("rejects self dependencies and invalid dependency names or ranges", () => {
    expect(rejected({ dependencies: { "@arona/counter": "^1.0.0" } })).toBe(true);
    expect(rejected({ dependencies: { Counter: "^1.0.0" } })).toBe(true);
    expect(rejected({ dependencies: { "@arona/logging": "latest" } })).toBe(true);
    expect(Exit.isSuccess(decode({ dependencies: { "@arona/logging": "^2.0.0" } }))).toBe(true);
  });

  it("reports all semantic issues instead of only the first", () => {
    const inspection = Effect.runSync(
      inspectManifest(
        manifestInput({
          keywords: ["counter", "Counter"],
          dependencies: { "@arona/counter": "^1.0.0" },
        }),
      ),
    );
    expect(inspection.valid).toBe(false);
    expect(inspection.issues.length).toBeGreaterThanOrEqual(2);
    expect(Option.isNone(inspection.manifest)).toBe(true);
  });
});
