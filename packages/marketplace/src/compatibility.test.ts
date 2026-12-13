import { describe, expect, it } from "@effect/vitest";
import { checkCompatibility, isCompatible } from "./compatibility";
import { makeManifest } from "./testing/fixtures";

describe("compatibility", () => {
  it("accepts a host inside the Arona range", () => {
    const report = checkCompatibility(makeManifest(), { arona: "0.0.3" });
    expect(report.compatible).toBe(true);
    expect(report.reasons).toEqual([]);
    expect(isCompatible(makeManifest(), { arona: "0.0.3" })).toBe(true);
  });

  it("rejects a host outside the Arona range", () => {
    const report = checkCompatibility(makeManifest(), { arona: "1.0.0" });
    expect(report.compatible).toBe(false);
    expect(report.reasons[0]?.scope).toBe("arona");
    expect(report.reasons[0]?.actual).toBe("1.0.0");
  });

  it("rejects a missing peer", () => {
    const manifest = makeManifest({
      compatibility: { arona: "^0.1.0", peers: { "@arona/logging": "^2.0.0" } },
    });
    const report = checkCompatibility(manifest, { arona: "0.1.0" });
    expect(report.compatible).toBe(false);
    expect(report.reasons[0]?.scope).toBe("@arona/logging");
    expect(report.reasons[0]?.actual).toBe("");
  });

  it("checks peer versions when the host provides them", () => {
    const manifest = makeManifest({
      compatibility: { arona: "^0.1.0", peers: { "@arona/logging": "^2.0.0" } },
    });
    expect(
      checkCompatibility(manifest, {
        arona: "0.1.0",
        peers: { "@arona/logging": "2.4.0" },
      }).compatible,
    ).toBe(true);
    const report = checkCompatibility(manifest, {
      arona: "0.1.0",
      peers: { "@arona/logging": "3.0.0" },
    });
    expect(report.compatible).toBe(false);
    expect(report.reasons[0]?.constraint).toBe("^2.0.0");
  });

  it("reports a non-semver host instead of crashing", () => {
    const report = checkCompatibility(makeManifest(), { arona: "latest" });
    expect(report.compatible).toBe(false);
    expect(report.reasons[0]?.message).toContain("not a semantic version");
  });
});
