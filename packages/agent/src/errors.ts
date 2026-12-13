import type { SessionStoreInconsistent } from "@arona/core";
import { Schema } from "effect";
import { AgentRunStatus } from "./event";
import { AgentApprovalStatus } from "./state";

/** The runtime could not read or write its message session. */
export class AgentPersistenceError extends Schema.TaggedError<
  AgentPersistenceError,
  { readonly brand: unique symbol }
>()("AgentPersistenceError", {
  sessionId: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The durable document in the session's props is missing or malformed. */
export class AgentStateInvalid extends Schema.TaggedError<
  AgentStateInvalid,
  { readonly brand: unique symbol }
>()("AgentStateInvalid", {
  sessionId: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The resumed session id does not exist in the store. */
export class AgentSessionNotFound extends Schema.TaggedError<
  AgentSessionNotFound,
  { readonly brand: unique symbol }
>()("AgentSessionNotFound", {
  sessionId: Schema.String,
}) {}

/** The run is terminal and rejects further activity. */
export class AgentFinished extends Schema.TaggedError<
  AgentFinished,
  { readonly brand: unique symbol }
>()("AgentFinished", {
  sessionId: Schema.String,
  status: AgentRunStatus,
}) {}

/** The approval id is unknown to this run. */
export class ApprovalNotFound extends Schema.TaggedError<
  ApprovalNotFound,
  { readonly brand: unique symbol }
>()("ApprovalNotFound", {
  sessionId: Schema.String,
  approvalId: Schema.String,
}) {}

/** Why a decision could not be applied. */
export const ApprovalStaleReason = Schema.Literals(["already-decided", "expired", "cancelled"]);
export type ApprovalStaleReason = typeof ApprovalStaleReason.Type;

/**
 * The approval is no longer open.
 *
 * A different decision after a decision, or any decision after timeout or
 * cancellation, fails here instead of overwriting human intent.
 */
export class ApprovalStale extends Schema.TaggedError<
  ApprovalStale,
  { readonly brand: unique symbol }
>()("ApprovalStale", {
  sessionId: Schema.String,
  approvalId: Schema.String,
  status: AgentApprovalStatus,
  reason: ApprovalStaleReason,
}) {}

/** The approval id is already in use. */
export class ApprovalAlreadyExists extends Schema.TaggedError<
  ApprovalAlreadyExists,
  { readonly brand: unique symbol }
>()("ApprovalAlreadyExists", {
  sessionId: Schema.String,
  approvalId: Schema.String,
}) {}

/** The channel could not open or update the platform message. */
export class AgentChannelError extends Schema.TaggedError<
  AgentChannelError,
  { readonly brand: unique symbol }
>()("AgentChannelError", {
  platform: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Errors every mutating runtime method can raise. */
export type AgentRuntimeError =
  | AgentPersistenceError
  | AgentStateInvalid
  | AgentSessionNotFound
  | AgentFinished
  | AgentChannelError;

/** Errors an approval decision can raise. */
export type AgentDecisionError = AgentRuntimeError | ApprovalNotFound | ApprovalStale;

/** The full public error union for the runtime. */
export type AgentError = AgentDecisionError | ApprovalAlreadyExists | SessionStoreInconsistent;
