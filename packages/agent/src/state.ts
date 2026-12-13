import { Match, Schema } from "effect";
import {
  AgentDecision,
  AgentRunStatus,
  type AgentApprovalRequestInput,
  type AgentEvent,
} from "./event";

/** The status of one tool call. */
export const AgentStepStatus = Schema.Literals(["running", "succeeded", "failed"]);
export type AgentStepStatus = typeof AgentStepStatus.Type;

/** One tool call and, once it settles, its result. */
export const AgentStep = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  input: Schema.NullOr(Schema.Json),
  status: AgentStepStatus,
  summary: Schema.NullOr(Schema.String),
  startedAt: Schema.Finite,
  finishedAt: Schema.NullOr(Schema.Finite),
  output: Schema.NullOr(Schema.Json),
});
export type AgentStep = typeof AgentStep.Type;

/** The latest streaming progress update. */
export const AgentProgress = Schema.Struct({
  label: Schema.String,
  percent: Schema.NullOr(Schema.Finite),
  detail: Schema.NullOr(Schema.String),
});
export type AgentProgress = typeof AgentProgress.Type;

/** A file or other durable output of the run. */
export const AgentArtifact = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.NullOr(Schema.String),
  mediaType: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
});
export type AgentArtifact = typeof AgentArtifact.Type;

/** A source the run cited. */
export const AgentCitation = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  snippet: Schema.NullOr(Schema.String),
});
export type AgentCitation = typeof AgentCitation.Type;

/** A handoff to another agent, queue or human. */
export const AgentHandoff = Schema.Struct({
  to: Schema.String,
  reason: Schema.NullOr(Schema.String),
});
export type AgentHandoff = typeof AgentHandoff.Type;

/** A non-terminal error surfaced on the message. */
export const AgentFailure = Schema.Struct({
  message: Schema.String,
  code: Schema.NullOr(Schema.String),
});
export type AgentFailure = typeof AgentFailure.Type;

export const AgentApprovalStatus = Schema.Literals([
  "pending",
  "approved",
  "rejected",
  "expired",
  "cancelled",
]);
export type AgentApprovalStatus = typeof AgentApprovalStatus.Type;

/** One accepted decision, kept forever for audit. */
export const AgentApprovalDecision = Schema.Struct({
  decision: AgentDecision,
  actor: Schema.String,
  source: Schema.String,
  reason: Schema.NullOr(Schema.String),
  at: Schema.Finite,
});
export type AgentApprovalDecision = typeof AgentApprovalDecision.Type;

/** A human-in-the-loop gate. */
export const AgentApproval = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  status: AgentApprovalStatus,
  requestedAt: Schema.Finite,
  expiresAt: Schema.NullOr(Schema.Finite),
  decisions: Schema.Array(AgentApprovalDecision),
});
export type AgentApproval = typeof AgentApproval.Type;

export const AgentAuditAction = Schema.Literals([
  "requested",
  "approved",
  "rejected",
  "expired",
  "cancelled",
]);
export type AgentAuditAction = typeof AgentAuditAction.Type;

/**
 * Append-only approval history.
 *
 * Only accepted transitions are written, so replaying the same decision does
 * not grow the trail. Refused attempts stay in the caller's error channel.
 */
export const AgentAuditEntry = Schema.Struct({
  seq: Schema.Int,
  approvalId: Schema.String,
  action: AgentAuditAction,
  actor: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  at: Schema.Finite,
});
export type AgentAuditEntry = typeof AgentAuditEntry.Type;

/**
 * The durable agent document stored in a message session's `props`.
 *
 * Everything here is JSON. The runtime folds events into this document and
 * writes it through the message session store's compare-and-set path.
 */
export const AgentState = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: AgentRunStatus,
  activity: Schema.String,
  progress: Schema.NullOr(AgentProgress),
  steps: Schema.Array(AgentStep),
  approvals: Schema.Array(AgentApproval),
  artifacts: Schema.Array(AgentArtifact),
  citations: Schema.Array(AgentCitation),
  handoff: Schema.NullOr(AgentHandoff),
  failure: Schema.NullOr(AgentFailure),
  summary: Schema.NullOr(Schema.String),
  audit: Schema.Array(AgentAuditEntry),
  revision: Schema.Int,
  startedAt: Schema.Finite,
  updatedAt: Schema.Finite,
});
export type AgentState = typeof AgentState.Type;

const FINISHED: ReadonlySet<AgentRunStatus> = new Set(["completed", "failed", "cancelled"]);

/** Whether a run accepts new activity. Finished runs are read-only. */
export const isFinished = (status: AgentRunStatus): boolean => FINISHED.has(status);

/** Whether any approval is still waiting for a human. */
export const pendingApprovals = (state: AgentState): ReadonlyArray<AgentApproval> =>
  state.approvals.filter((approval) => approval.status === "pending");

/** A fresh run document. `revision` starts at zero and grows per write. */
export const emptyState = (id: string, title: string, at: number): AgentState => ({
  id,
  title,
  status: "idle",
  activity: "Ready",
  progress: null,
  steps: [],
  approvals: [],
  artifacts: [],
  citations: [],
  handoff: null,
  failure: null,
  summary: null,
  audit: [],
  revision: 0,
  startedAt: at,
  updatedAt: at,
});

const touch = (state: AgentState, at: number): AgentState => ({
  ...state,
  revision: state.revision + 1,
  updatedAt: at,
});

const auditEntry = (state: AgentState, entry: Omit<AgentAuditEntry, "seq">): AgentAuditEntry => ({
  seq: state.audit.length + 1,
  ...entry,
});

/** Appends an approval request, or `undefined` when the id already exists. */
export const requestApprovalInState = (
  state: AgentState,
  input: AgentApprovalRequestInput,
  at: number,
): AgentState | undefined => {
  if (state.approvals.some((approval) => approval.id === input.approvalId)) return undefined;
  const approval: AgentApproval = {
    id: input.approvalId,
    title: input.title,
    detail: input.detail ?? null,
    status: "pending",
    requestedAt: at,
    expiresAt: input.expiresAt ?? null,
    decisions: [],
  };
  return touch(
    {
      ...state,
      status: "waiting_approval",
      activity: `Waiting for approval: ${input.title}`,
      approvals: [...state.approvals, approval],
      audit: [
        ...state.audit,
        auditEntry(state, {
          approvalId: input.approvalId,
          action: "requested",
          actor: null,
          source: null,
          reason: null,
          at,
        }),
      ],
    },
    at,
  );
};

/** Recomputes the run status after an approval settles. */
const statusAfterApprovals = (state: AgentState): AgentRunStatus =>
  state.status === "waiting_approval" && pendingApprovals(state).length === 0
    ? "running"
    : state.status;

/**
 * Applies a decision to a pending approval, or `undefined` when the approval is
 * missing or no longer pending.
 */
export const applyDecisionInState = (
  state: AgentState,
  input: {
    readonly approvalId: string;
    readonly decision: AgentDecision;
    readonly actor: string;
    readonly source: string;
    readonly reason?: string | undefined;
  },
  at: number,
): AgentState | undefined => {
  const index = state.approvals.findIndex(
    (approval) => approval.id === input.approvalId && approval.status === "pending",
  );
  const approval = state.approvals[index];
  if (index < 0 || approval === undefined) return undefined;

  const approved = input.decision === "approve";
  const decisions = [
    ...approval.decisions,
    {
      decision: input.decision,
      actor: input.actor,
      source: input.source,
      reason: input.reason ?? null,
      at,
    },
  ];
  const approvals = state.approvals.map((current, position) =>
    position === index
      ? { ...current, status: approved ? ("approved" as const) : ("rejected" as const), decisions }
      : current,
  );
  const next: AgentState = {
    ...state,
    approvals,
    audit: [
      ...state.audit,
      auditEntry(state, {
        approvalId: input.approvalId,
        action: approved ? "approved" : "rejected",
        actor: input.actor,
        source: input.source,
        reason: input.reason ?? null,
        at,
      }),
    ],
    activity: approved ? `Approved: ${approval.title}` : `Rejected: ${approval.title}`,
  };
  return touch({ ...next, status: statusAfterApprovals(next) }, at);
};

/** Marks every pending approval whose deadline passed as expired. */
export const expirePendingApprovals = (
  state: AgentState,
  at: number,
): { readonly state: AgentState; readonly expired: number } => {
  const expiredIds = state.approvals
    .filter(
      (approval) =>
        approval.status === "pending" && approval.expiresAt !== null && approval.expiresAt <= at,
    )
    .map((approval) => approval.id);
  if (expiredIds.length === 0) return { state, expired: 0 };

  let audit = state.audit;
  const approvals = state.approvals.map((approval) => {
    if (!expiredIds.includes(approval.id)) return approval;
    audit = [
      ...audit,
      auditEntry(
        { ...state, audit },
        {
          approvalId: approval.id,
          action: "expired",
          actor: null,
          source: null,
          reason: null,
          at,
        },
      ),
    ];
    return { ...approval, status: "expired" as const };
  });
  const next: AgentState = {
    ...state,
    approvals,
    audit,
    activity: `Approval expired: ${expiredIds.join(", ")}`,
  };
  return {
    state: touch({ ...next, status: statusAfterApprovals(next) }, at),
    expired: expiredIds.length,
  };
};

/** Cancels one pending approval, or `undefined` when it is not pending. */
export const cancelApprovalInState = (
  state: AgentState,
  input: {
    readonly approvalId: string;
    readonly actor: string;
    readonly source: string;
    readonly reason?: string | undefined;
  },
  at: number,
): AgentState | undefined => {
  const index = state.approvals.findIndex(
    (approval) => approval.id === input.approvalId && approval.status === "pending",
  );
  const approval = state.approvals[index];
  if (index < 0 || approval === undefined) return undefined;
  const approvals = state.approvals.map((current, position) =>
    position === index ? { ...current, status: "cancelled" as const } : current,
  );
  const next: AgentState = {
    ...state,
    approvals,
    audit: [
      ...state.audit,
      auditEntry(state, {
        approvalId: input.approvalId,
        action: "cancelled",
        actor: input.actor,
        source: input.source,
        reason: input.reason ?? null,
        at,
      }),
    ],
    activity: `Approval cancelled: ${approval.title}`,
  };
  return touch({ ...next, status: statusAfterApprovals(next) }, at);
};

/** Cancels every pending approval, used when the run becomes terminal. */
const cancelPending = (state: AgentState, at: number, reason: string): AgentState => {
  const pending = state.approvals.filter((approval) => approval.status === "pending");
  if (pending.length === 0) return state;
  let audit = state.audit;
  const approvals = state.approvals.map((approval) => {
    if (approval.status !== "pending") return approval;
    audit = [
      ...audit,
      auditEntry(
        { ...state, audit },
        {
          approvalId: approval.id,
          action: "cancelled",
          actor: null,
          source: null,
          reason,
          at,
        },
      ),
    ];
    return { ...approval, status: "cancelled" as const };
  });
  return { ...state, approvals, audit };
};

/** Marks the run completed and cancels anything still pending. */
export const completeState = (
  state: AgentState,
  summary: string | undefined,
  at: number,
): AgentState =>
  touch(
    {
      ...cancelPending(state, at, "run completed"),
      status: "completed",
      activity: summary ?? "Completed",
      progress: null,
      summary: summary ?? null,
      // A later successful completion clears a recoverable error that was
      // rendered while the run was still active.
      failure: null,
    },
    at,
  );

/** Marks the run failed and cancels anything still pending. */
export const failState = (state: AgentState, failure: AgentFailure, at: number): AgentState =>
  touch(
    {
      ...cancelPending(state, at, "run failed"),
      status: "failed",
      activity: failure.message,
      progress: null,
      failure,
    },
    at,
  );

/** Starts or renames a run. */
export const startState = (
  state: AgentState,
  title: string,
  detail: string | undefined,
  at: number,
): AgentState =>
  touch(
    {
      ...state,
      title,
      status: state.status === "idle" ? "running" : state.status,
      activity: detail ?? "Starting",
    },
    at,
  );

/**
 * Folds one event into a run document.
 *
 * This is the replay function: the runtime writes the folded document, and a
 * restarted process can rebuild it from the same event stream. It is total, so
 * a stale or duplicate event cannot corrupt a document.
 */
export const foldEvent = (state: AgentState, event: AgentEvent, at: number): AgentState =>
  Match.value(event).pipe(
    Match.tag("Started", (event) => startState(state, event.title, event.detail, at)),
    Match.tag("Status", (event) =>
      isFinished(state.status)
        ? state
        : touch(
            {
              ...state,
              status: event.status,
              activity: event.detail ?? state.activity,
            },
            at,
          ),
    ),
    Match.tag("Progress", (event) =>
      touch(
        {
          ...state,
          status: isFinished(state.status) ? state.status : "running",
          activity: event.label,
          progress: {
            label: event.label,
            percent: event.percent ?? null,
            detail: event.detail ?? null,
          },
        },
        at,
      ),
    ),
    Match.tag("ToolCall", (event) =>
      state.steps.some((step) => step.id === event.toolCallId)
        ? state
        : touch(
            {
              ...state,
              status: isFinished(state.status) ? state.status : "running",
              activity: `Calling ${event.name}`,
              steps: [
                ...state.steps,
                {
                  id: event.toolCallId,
                  name: event.name,
                  input: event.input ?? null,
                  status: "running",
                  summary: null,
                  startedAt: at,
                  finishedAt: null,
                  output: null,
                },
              ],
            },
            at,
          ),
    ),
    Match.tag("ToolResult", (event) => {
      const index = state.steps.findIndex((step) => step.id === event.toolCallId);
      const replaced: AgentStep = {
        id: event.toolCallId,
        name: state.steps[index]?.name ?? "unknown",
        input: state.steps[index]?.input ?? null,
        status: event.ok ? "succeeded" : "failed",
        summary: event.summary,
        startedAt: state.steps[index]?.startedAt ?? at,
        finishedAt: at,
        output: event.output ?? null,
      };
      const steps =
        index < 0
          ? [...state.steps, replaced]
          : state.steps.map((step, position) => (position === index ? replaced : step));
      return touch(
        {
          ...state,
          status: isFinished(state.status) ? state.status : "running",
          activity: event.summary,
          steps,
        },
        at,
      );
    }),
    Match.tag("ApprovalRequested", (event) =>
      isFinished(state.status) ? state : (requestApprovalInState(state, event, at) ?? state),
    ),
    Match.tag("ApprovalDecided", (event) => applyDecisionInState(state, event, at) ?? state),
    Match.tag("Artifact", (event) =>
      touch(
        {
          ...state,
          artifacts: [
            ...state.artifacts.filter((artifact) => artifact.id !== event.artifactId),
            {
              id: event.artifactId,
              name: event.name,
              url: event.url ?? null,
              mediaType: event.mediaType ?? null,
              description: event.description ?? null,
            },
          ],
        },
        at,
      ),
    ),
    Match.tag("Citation", (event) =>
      touch(
        {
          ...state,
          citations: [
            ...state.citations.filter((citation) => citation.id !== event.citationId),
            {
              id: event.citationId,
              title: event.title,
              url: event.url,
              snippet: event.snippet ?? null,
            },
          ],
        },
        at,
      ),
    ),
    Match.tag("Error", (event) =>
      touch(
        {
          ...state,
          activity: event.message,
          failure: { message: event.message, code: event.code ?? null },
        },
        at,
      ),
    ),
    Match.tag("Handoff", (event) =>
      touch(
        {
          ...state,
          activity: `Handed off to ${event.to}`,
          handoff: { to: event.to, reason: event.reason ?? null },
        },
        at,
      ),
    ),
    Match.tag("Completed", (event) => completeState(state, event.summary, at)),
    Match.exhaustive,
  );
