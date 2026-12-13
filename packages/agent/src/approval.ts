import { Data } from "effect";
import type { AgentDecision } from "./event";
import { ApprovalNotFound, ApprovalStale, type ApprovalStaleReason } from "./errors";
import {
  applyDecisionInState,
  cancelApprovalInState,
  expirePendingApprovals,
  type AgentApprovalStatus,
  type AgentState,
} from "./state";

/** A decision attempt: applied, already applied, or refused. */
export type ApprovalAttempt = Data.TaggedEnum<{
  accepted: { readonly state: AgentState };
  duplicate: { readonly state: AgentState };
  rejected: {
    readonly state: AgentState;
    readonly error: ApprovalNotFound | ApprovalStale;
  };
}>;
export const ApprovalAttempt = Data.taggedEnum<ApprovalAttempt>();

/** A cancellation attempt. */
export type ApprovalCancelAttempt = Data.TaggedEnum<{
  cancelled: { readonly state: AgentState };
  rejected: {
    readonly state: AgentState;
    readonly error: ApprovalNotFound | ApprovalStale;
  };
}>;
export const ApprovalCancelAttempt = Data.taggedEnum<ApprovalCancelAttempt>();

export interface ApprovalInput {
  readonly approvalId: string;
  readonly decision: AgentDecision;
  readonly actor: string;
  readonly source: string;
  readonly reason?: string | undefined;
}

export interface ApprovalCancelInput {
  readonly approvalId: string;
  readonly actor: string;
  readonly source: string;
  readonly reason?: string | undefined;
}

const staleReasonOf = (status: AgentApprovalStatus): ApprovalStaleReason =>
  status === "expired" ? "expired" : status === "cancelled" ? "cancelled" : "already-decided";

const stale = (state: AgentState, approvalId: string, status: AgentApprovalStatus): ApprovalStale =>
  new ApprovalStale({
    sessionId: state.id,
    approvalId,
    status,
    reason: staleReasonOf(status),
  });

/**
 * Applies a human decision.
 *
 * Idempotency is exact: repeating the decision that already closed an approval
 * returns `duplicate` and leaves the document untouched. A different decision,
 * or any decision after timeout or cancellation, is refused with a typed stale
 * error. Timeout is enforced lazily here as well as by `expire`, so a decision
 * cannot win a race against the clock.
 */
export const decideApproval = (
  state: AgentState,
  input: ApprovalInput,
  at: number,
): ApprovalAttempt => {
  const approval = state.approvals.find((current) => current.id === input.approvalId);
  if (approval === undefined) {
    return ApprovalAttempt.rejected({
      state,
      error: new ApprovalNotFound({ sessionId: state.id, approvalId: input.approvalId }),
    });
  }

  if (approval.status === "pending") {
    if (approval.expiresAt !== null && approval.expiresAt <= at) {
      const expired = expirePendingApprovals(state, at);
      return ApprovalAttempt.rejected({
        state: expired.state,
        error: stale(expired.state, input.approvalId, "expired"),
      });
    }
    const decided = applyDecisionInState(state, input, at);
    return decided === undefined
      ? ApprovalAttempt.rejected({
          state,
          error: stale(state, input.approvalId, approval.status),
        })
      : ApprovalAttempt.accepted({ state: decided });
  }

  const previous = approval.decisions.at(-1)?.decision;
  return previous === input.decision
    ? ApprovalAttempt.duplicate({ state })
    : ApprovalAttempt.rejected({
        state,
        error: stale(state, input.approvalId, approval.status),
      });
};

/** Cancels a pending approval, for example because the run moved on. */
export const cancelApproval = (
  state: AgentState,
  input: ApprovalCancelInput,
  at: number,
): ApprovalCancelAttempt => {
  const approval = state.approvals.find((current) => current.id === input.approvalId);
  if (approval === undefined) {
    return ApprovalCancelAttempt.rejected({
      state,
      error: new ApprovalNotFound({ sessionId: state.id, approvalId: input.approvalId }),
    });
  }
  if (approval.status !== "pending") {
    return ApprovalCancelAttempt.rejected({
      state,
      error: stale(state, input.approvalId, approval.status),
    });
  }
  const cancelled = cancelApprovalInState(state, input, at);
  return cancelled === undefined
    ? ApprovalCancelAttempt.rejected({
        state,
        error: stale(state, input.approvalId, approval.status),
      })
    : ApprovalCancelAttempt.cancelled({ state: cancelled });
};
