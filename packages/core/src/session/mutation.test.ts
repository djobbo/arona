import { describe, expect, it } from "@effect/vitest";
import { SessionMutation } from "./advance";
import { decideMutation } from "./mutation";
import type { MessageSession } from "./schema";

const current = (overrides: Partial<MessageSession> = {}): MessageSession => ({
  id: "session-1",
  version: 3,
  status: "active",
  component: "Counter",
  build: "test",
  props: { n: 0 },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const update = SessionMutation.update({
  now: 10,
  update: (session) => ({ ...session, props: { n: 1 } }),
});

describe("decideMutation", () => {
  it("returns a closed record before a lease or version problem", () => {
    const decision = decideMutation({
      current: current({ status: "closed" }),
      now: 10,
      mutation: update,
      expectedVersion: 0,
      leaseOwner: "bob",
    });
    expect(decision.kind).toBe("closed");
  });

  it("returns an expired record before a lease or version problem", () => {
    const decision = decideMutation({
      current: current({ expiresAt: 5 }),
      now: 10,
      mutation: update,
      expectedVersion: 0,
      leaseOwner: "bob",
    });
    expect(decision.kind).toBe("expired");
  });

  it("reports a foreign lease before a stale version", () => {
    const decision = decideMutation({
      current: current(),
      now: 10,
      mutation: update,
      expectedVersion: 0,
      leaseOwner: "bob",
      lease: { owner: "alice", until: 100 },
    });
    expect(decision.kind).toBe("leaseLost");
  });

  it("reports a stale version after the lease passes", () => {
    const decision = decideMutation({
      current: current(),
      now: 10,
      mutation: update,
      expectedVersion: 0,
      leaseOwner: "alice",
      lease: { owner: "alice", until: 100 },
    });
    expect(decision).toEqual({ kind: "conflict", actual: 3 });
  });

  it("does not build a lazy mutation when a guard fails", () => {
    let built = false;
    const decision = decideMutation({
      current: current(),
      now: 10,
      expectedVersion: 0,
      mutation: () => {
        built = true;
        return update;
      },
    });
    expect(decision.kind).toBe("conflict");
    expect(built).toBe(false);
  });

  it("advances when every guard passes", () => {
    const decision = decideMutation({
      current: current(),
      now: 10,
      mutation: update,
      expectedVersion: 3,
      leaseOwner: "alice",
      lease: { owner: "alice", until: 100 },
    });
    expect(decision.kind).toBe("ok");
    if (decision.kind === "ok") {
      expect(decision.session.version).toBe(4);
      expect(decision.session.props).toEqual({ n: 1 });
    }
  });
});
