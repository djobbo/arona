import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as Residency from "./residency.ts";

const policy = new Residency.ResidencyPolicy({
  allowedRegions: ["eu-west-1", "eu-central-1"],
  defaultRegion: "eu-west-1",
  allowCrossRegionReplication: false,
});

describe("data residency", () => {
  it("accepts allowed regions and rejects others", () => {
    expect(Residency.allowsRegion(policy, "eu-central-1")).toBe(true);
    expect(Residency.allowsRegion(policy, "us-east-1")).toBe(false);
  });

  it.effect("validates the policy default before use", () =>
    Effect.gen(function* () {
      yield* Residency.validateResidencyPolicy(policy);

      const invalid = new Residency.ResidencyPolicy({
        allowedRegions: ["eu-west-1"],
        defaultRegion: "us-east-1",
        allowCrossRegionReplication: false,
      });
      const error = yield* Residency.validateResidencyPolicy(invalid).pipe(Effect.flip);
      expect(error.code).toBe("default_region_not_allowed");
      expect(error.region).toBe("us-east-1");
    }),
  );

  it.effect("fails closed for a region outside the policy", () =>
    Effect.gen(function* () {
      yield* Residency.checkRegion(policy, "eu-west-1");
      const error = yield* Residency.checkRegion(policy, "us-east-1").pipe(Effect.flip);
      expect(error.code).toBe("region_not_allowed");

      const placement = new Residency.Placement({
        dataClass: "personal",
        region: "us-east-1",
      });
      const placementError = yield* Residency.checkPlacement(policy, placement).pipe(Effect.flip);
      expect(placementError.region).toBe("us-east-1");
    }),
  );

  it("allows replication only when policy permits both regions", () => {
    expect(Residency.allowsReplication(policy, "eu-west-1", "eu-west-1")).toBe(true);
    expect(Residency.allowsReplication(policy, "eu-west-1", "eu-central-1")).toBe(false);

    const replicated = new Residency.ResidencyPolicy({
      allowedRegions: ["eu-west-1", "eu-central-1"],
      defaultRegion: "eu-west-1",
      allowCrossRegionReplication: true,
    });
    expect(Residency.allowsReplication(replicated, "eu-west-1", "eu-central-1")).toBe(true);
    expect(Residency.allowsReplication(replicated, "eu-west-1", "us-east-1")).toBe(false);
  });

  it.effect("chooses the default region when the caller omits one", () =>
    Effect.gen(function* () {
      expect(yield* Residency.regionFor(policy, undefined)).toBe("eu-west-1");
      expect(yield* Residency.regionFor(policy, "eu-central-1")).toBe("eu-central-1");
      const error = yield* Residency.regionFor(policy, "us-east-1").pipe(Effect.flip);
      expect(error.code).toBe("region_not_allowed");
    }),
  );
});
