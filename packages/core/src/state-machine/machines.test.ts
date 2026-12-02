import type { AnyStateMachine } from "xstate";
import { describe, expect, it } from "vite-plus/test";
import {
  IllegalTransitionError,
  LeaseEvent,
  LeaseState,
  interactionMachine,
  interactionModel,
  leaseMachine,
  leaseModel,
  leaseTransition,
  reachableStates,
  transitionOrThrow,
  rootMachine,
  rootModeMachine,
  rootModeModel,
  rootModel,
  sessionMachine,
  sessionModel,
  targetMachine,
  targetModeMachine,
  targetModeModel,
  targetModel,
  type StateMachineTable,
} from "./index";

const verifyTable = (table: StateMachineTable<string, string>, model: AnyStateMachine): void => {
  expect(Object.keys(model.states).sort()).toEqual([...table.states].sort());
  expect([...reachableStates(table)].sort()).toEqual([...table.states].sort());

  for (const event of table.events) {
    expect(
      table.edges.some((edge) => edge.event === event),
      `event declaration has no edge: ${event}`,
    ).toBe(true);
  }

  for (const state of table.terminal) {
    expect(table.states).toContain(state);
  }

  for (const edge of table.edges) {
    expect(table.states).toContain(edge.from);
    expect(table.states).toContain(edge.to);
  }
};

describe("XState machine models", () => {
  it("verifies the session lifecycle", () => {
    verifyTable(sessionMachine, sessionModel);
  });

  it("verifies the writer lease", () => {
    verifyTable(leaseMachine, leaseModel);
  });

  it("verifies the message target", () => {
    verifyTable(targetMachine, targetModel);
  });

  it("verifies the message root", () => {
    verifyTable(rootMachine, rootModel);
  });

  it("verifies the message target mode", () => {
    verifyTable(targetModeMachine, targetModeModel);
  });

  it("verifies the message root mode", () => {
    verifyTable(rootModeMachine, rootModeModel);
  });

  it("verifies the buffered interaction", () => {
    verifyTable(interactionMachine, interactionModel);
  });

  it("rejects an illegal transition instead of coercing it", () => {
    expect(() => transitionOrThrow(interactionMachine, "idle", "start")).toThrow(
      IllegalTransitionError,
    );
    expect(transitionOrThrow(interactionMachine, "idle", "arrive")).toBe("waiting");
    expect(transitionOrThrow(interactionMachine, "waiting", "start")).toBe("running");
  });

  it("names the machine in a transition error", () => {
    try {
      transitionOrThrow(interactionMachine, "running", "arrive");
      throw new Error("expected an illegal transition");
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalTransitionError);
      expect((error as IllegalTransitionError).machineName).toBe("arona/interaction");
      expect((error as IllegalTransitionError).code).toBe("state-machine/illegal-transition");
    }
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
