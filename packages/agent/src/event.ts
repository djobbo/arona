import { Schema } from "effect";

/**
 * Every state an agent run can be in.
 *
 * `waiting_approval` is its own state because the runtime holds the message
 * open for a human instead of polling an agent framework.
 */
export const AgentRunStatus = Schema.Literals([
  "idle",
  "running",
  "waiting_approval",
  "completed",
  "failed",
  "cancelled",
]);
export type AgentRunStatus = typeof AgentRunStatus.Type;

/** A human decision on one approval request. */
export const AgentDecision = Schema.Literals(["approve", "reject"]);
export type AgentDecision = typeof AgentDecision.Type;

/** Where a decision came from. Free-form so custom hosts keep their identity. */
export const AgentDecisionSource = Schema.String;
export type AgentDecisionSource = typeof AgentDecisionSource.Type;

/* Events ------------------------------------------------------------------- */

/** The run began, or was renamed while it runs. */
export const StartedEvent = Schema.TaggedStruct("Started", {
  title: Schema.String,
  detail: Schema.optional(Schema.String),
});

/** A coarse status update such as "searching the docs". */
export const StatusEvent = Schema.TaggedStruct("Status", {
  status: AgentRunStatus,
  detail: Schema.optional(Schema.String),
});

/** A streaming progress update, optionally with a percentage. */
export const ProgressEvent = Schema.TaggedStruct("Progress", {
  label: Schema.String,
  percent: Schema.optional(Schema.Finite),
  detail: Schema.optional(Schema.String),
});

/** The agent asked a tool to run. */
export const ToolCallEvent = Schema.TaggedStruct("ToolCall", {
  toolCallId: Schema.String,
  name: Schema.String,
  input: Schema.optional(Schema.Json),
});

/** A tool finished. Results are matched to calls by `toolCallId`. */
export const ToolResultEvent = Schema.TaggedStruct("ToolResult", {
  toolCallId: Schema.String,
  ok: Schema.Boolean,
  summary: Schema.String,
  output: Schema.optional(Schema.Json),
});

/** The run needs a human to approve or reject something. */
export const ApprovalRequestedEvent = Schema.TaggedStruct("ApprovalRequested", {
  approvalId: Schema.String,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  /** Epoch milliseconds after which the request is stale. */
  expiresAt: Schema.optional(Schema.Finite),
});

/** A human answered an approval request. */
export const ApprovalDecidedEvent = Schema.TaggedStruct("ApprovalDecided", {
  approvalId: Schema.String,
  decision: AgentDecision,
  actor: Schema.String,
  source: AgentDecisionSource,
  reason: Schema.optional(Schema.String),
});

/** The run produced a file, report or any other durable artifact. */
export const ArtifactEvent = Schema.TaggedStruct("Artifact", {
  artifactId: Schema.String,
  name: Schema.String,
  url: Schema.optional(Schema.String),
  mediaType: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});

/** The run cited an external source. */
export const CitationEvent = Schema.TaggedStruct("Citation", {
  citationId: Schema.String,
  title: Schema.String,
  url: Schema.String,
  snippet: Schema.optional(Schema.String),
});

/** A recoverable error the run wants to surface without failing. */
export const ErrorEvent = Schema.TaggedStruct("Error", {
  message: Schema.String,
  code: Schema.optional(Schema.String),
});

/** The run handed work to another agent, queue or human. */
export const HandoffEvent = Schema.TaggedStruct("Handoff", {
  to: Schema.String,
  reason: Schema.optional(Schema.String),
});

/** The run finished successfully. */
export const CompletedEvent = Schema.TaggedStruct("Completed", {
  summary: Schema.optional(Schema.String),
});

/**
 * Streaming events a running agent can append.
 *
 * Start, approvals, handoff and completion have their own runtime methods so
 * they cannot be reached accidentally through `emit`.
 */
export const AgentActivityEvent = Schema.Union([
  ProgressEvent,
  ToolCallEvent,
  ToolResultEvent,
  ErrorEvent,
  ArtifactEvent,
  CitationEvent,
  HandoffEvent,
]);
export type AgentActivityEvent = typeof AgentActivityEvent.Type;

/** The complete event vocabulary. Persisted by the runtime for replay. */
export const AgentEvent = Schema.Union([
  StartedEvent,
  StatusEvent,
  ProgressEvent,
  ToolCallEvent,
  ToolResultEvent,
  ApprovalRequestedEvent,
  ApprovalDecidedEvent,
  ArtifactEvent,
  CitationEvent,
  ErrorEvent,
  HandoffEvent,
  CompletedEvent,
]);
export type AgentEvent = typeof AgentEvent.Type;

/* Inputs ------------------------------------------------------------------- */

/** Starts a run. The title is fixed at creation, the detail is not. */
export const AgentStartInput = Schema.Struct({
  detail: Schema.optional(Schema.String),
});
export type AgentStartInput = typeof AgentStartInput.Type;

/** A streaming progress update. */
export const AgentProgressInput = Schema.Struct({
  label: Schema.String,
  percent: Schema.optional(Schema.Finite),
  detail: Schema.optional(Schema.String),
});
export type AgentProgressInput = typeof AgentProgressInput.Type;

/** Asks a human to approve or reject work. */
export const AgentApprovalRequestInput = Schema.Struct({
  approvalId: Schema.String,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  /** Epoch milliseconds. Omit for an approval that never times out. */
  expiresAt: Schema.optional(Schema.Finite),
});
export type AgentApprovalRequestInput = typeof AgentApprovalRequestInput.Type;

/** A decision from a platform interaction. */
export const AgentApprovalDecisionInput = Schema.Struct({
  approvalId: Schema.String,
  actor: Schema.String,
  source: AgentDecisionSource,
  reason: Schema.optional(Schema.String),
});
export type AgentApprovalDecisionInput = typeof AgentApprovalDecisionInput.Type;

/** Cancels a pending approval, for example because the run moved on. */
export const AgentApprovalCancelInput = Schema.Struct({
  approvalId: Schema.String,
  actor: Schema.String,
  source: AgentDecisionSource,
  reason: Schema.optional(Schema.String),
});
export type AgentApprovalCancelInput = typeof AgentApprovalCancelInput.Type;

/** Finishes a run successfully. */
export const AgentCompleteInput = Schema.Struct({
  summary: Schema.optional(Schema.String),
});
export type AgentCompleteInput = typeof AgentCompleteInput.Type;

/** Fails a run with a typed, human-readable message. */
export const AgentFailInput = Schema.Struct({
  message: Schema.String,
  code: Schema.optional(Schema.String),
});
export type AgentFailInput = typeof AgentFailInput.Type;
