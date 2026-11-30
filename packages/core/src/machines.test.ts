import { MachineTest } from "@typeonce/effect-machine/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  LeaseEvent,
  LeaseState,
  leaseModel,
  leaseTransition,
  rootModel,
  sessionModel,
  targetModel,
} from "./state-machine";

describe("effect-machine models", () => {
  it("verifies the session lifecycle", () => {
    const report = Effect.runSync(MachineTest.check(sessionModel));
    expect(report.ok, MachineTest.formatCheckReport(report)).toBe(true);
  });

  it("verifies the writer lease", () => {
    const report = Effect.runSync(MachineTest.check(leaseModel));
    expect(report.ok, MachineTest.formatCheckReport(report)).toBe(true);
  });

  it("verifies the message target", () => {
    const report = Effect.runSync(MachineTest.check(targetModel));
    expect(report.ok, MachineTest.formatCheckReport(report)).toBe(true);
  });

  it("verifies the message root", () => {
    const report = Effect.runSync(MachineTest.check(rootModel));
    expect(report.ok, MachineTest.formatCheckReport(report)).toBe(true);
  });
});

describe("writer lease clock", () => {
  const held = LeaseState.held({ owner: "alice", until: 10 });

  it("expires at the caller's clock instead of zero", () => {
    expect(leaseTransition(held, LeaseEvent.expire({ now: 9 })).ok).toBe(false);
    const expired = leaseTransition(held, LeaseEvent.expire({ now: 10 }));
    expect(expired.ok).toBe(true);
    expect(LeaseState.$is("free")(expired.state)).toBe(true);
  });

  it("does not let another owner take a live lease", () => {
    const denied = leaseTransition(held, LeaseEvent.acquire({ owner: "bob", ttlMs: 5, now: 9 }));
    expect(denied.ok).toBe(false);
    expect(denied.changed).toBe(false);
  });

  it("lets another owner take an expired lease", () => {
    const granted = leaseTransition(held, LeaseEvent.acquire({ owner: "bob", ttlMs: 5, now: 10 }));
    expect(granted.ok).toBe(true);
    expect(LeaseState.$is("held")(granted.state)).toBe(true);
    if (LeaseState.$is("held")(granted.state)) {
      expect(granted.state.owner).toBe("bob");
      expect(granted.state.until).toBe(15);
    }
  });
});
