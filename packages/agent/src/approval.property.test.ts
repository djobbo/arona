import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { ApprovalAttempt, decideApproval, type ApprovalInput } from "./approval";
import { emptyState, requestApprovalInState } from "./state";

const at = 1_700_000_000_000;

const approvedState = () => {
  const base = emptyState("property", "Property run", at);
  const requested = requestApprovalInState(base, { approvalId: "a1", title: "Proceed" }, at + 1);
  if (requested === undefined) throw new Error("approval request was not recorded");
  const attempt = decideApproval(
    requested,
    { approvalId: "a1", decision: "approve", actor: "u1", source: "test" },
    at + 2,
  );
  if (!ApprovalAttempt.$is("accepted")(attempt)) {
    throw new Error("the first decision was not accepted");
  }
  return attempt.state;
};

describe("approval algebra", () => {
  it("is idempotent for every repetition of the same decision", () => {
    const accepted = approvedState();
    const decision: ApprovalInput = {
      approvalId: "a1",
      decision: "approve",
      actor: "u1",
      source: "test",
    };

    fc.assert(
      fc.property(fc.nat({ max: 25 }), (repeats) => {
        let state = accepted;
        for (let index = 0; index < repeats; index += 1) {
          const attempt = decideApproval(state, decision, at + 10 + index);
          if (!ApprovalAttempt.$is("duplicate")(attempt)) return false;
          if (attempt.state !== state) return false;
          state = attempt.state;
        }
        return state.revision === accepted.revision;
      }),
    );
  });

  it("never lets the opposite decision overwrite a settled one", () => {
    const accepted = approvedState();
    fc.assert(
      fc.property(fc.nat({ max: 25 }), (repeats) => {
        const attempt = decideApproval(
          accepted,
          {
            approvalId: "a1",
            decision: "reject",
            actor: "u2",
            source: "test",
          },
          at + 100 + repeats,
        );
        if (!ApprovalAttempt.$is("rejected")(attempt)) return false;
        return attempt.state === accepted;
      }),
    );
  });

  it("preserves the audit trail length across replays", () => {
    const accepted = approvedState();
    expect(accepted.audit.map((entry) => entry.action)).toEqual(["requested", "approved"]);
    const replay = decideApproval(
      accepted,
      { approvalId: "a1", decision: "approve", actor: "u1", source: "test" },
      at + 500,
    );
    expect(ApprovalAttempt.$is("duplicate")(replay)).toBe(true);
    expect(replay.state.audit).toHaveLength(2);
  });
});
