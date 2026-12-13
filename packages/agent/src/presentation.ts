import { Match, Schema } from "effect";
import { AgentRunStatus } from "./event";
import type { AgentApproval, AgentArtifact, AgentCitation, AgentState, AgentStep } from "./state";
import { pendingApprovals } from "./state";

/** The platforms this package presents for. */
export const AgentPlatform = Schema.Literals(["discord", "slack"]);
export type AgentPlatform = typeof AgentPlatform.Type;

/**
 * What one platform's message vocabulary can render.
 *
 * Presentation degrades explicitly when a control is missing instead of
 * silently dropping it or sending an invalid payload.
 */
export const AgentCapabilities = Schema.Struct({
  platform: AgentPlatform,
  /** Inline action buttons, used for approve/reject. */
  buttons: Schema.Boolean,
  /** A modal that can collect a rejection reason in one interaction. */
  modals: Schema.Boolean,
  /** Inline attachment previews. Without them artifacts become links. */
  attachments: Schema.Boolean,
  /** A container accent color. */
  accentColor: Schema.Boolean,
  /** Buttons per action row. */
  maxButtons: Schema.Int,
  /** Blocks before the platform rejects the payload. */
  maxBlocks: Schema.Int,
});
export type AgentCapabilities = typeof AgentCapabilities.Type;

export const DiscordCapabilities: AgentCapabilities = {
  platform: "discord",
  buttons: true,
  modals: true,
  attachments: true,
  accentColor: true,
  maxButtons: 5,
  maxBlocks: 35,
};

export const SlackCapabilities: AgentCapabilities = {
  platform: "slack",
  buttons: true,
  modals: false,
  attachments: false,
  accentColor: false,
  maxButtons: 5,
  maxBlocks: 45,
};

/** The capabilities of a built-in platform. */
export const capabilitiesFor = (platform: AgentPlatform): AgentCapabilities =>
  platform === "discord" ? DiscordCapabilities : SlackCapabilities;

/* Blocks ------------------------------------------------------------------- */

/** The run title. */
export const HeadingBlock = Schema.TaggedStruct("Heading", {
  text: Schema.String,
});
export type HeadingBlock = typeof HeadingBlock.Type;

/** Status line with an optional detail. */
export const StatusBlock = Schema.TaggedStruct("Status", {
  status: AgentRunStatus,
  label: Schema.String,
  detail: Schema.NullOr(Schema.String),
});
export type StatusBlock = typeof StatusBlock.Type;

/** A streaming progress line. `bar` is a plain-text progress bar. */
export const ProgressBlock = Schema.TaggedStruct("Progress", {
  label: Schema.String,
  percent: Schema.NullOr(Schema.Int),
  bar: Schema.String,
  detail: Schema.NullOr(Schema.String),
});
export type ProgressBlock = typeof ProgressBlock.Type;

/** One tool call and its result, if any. */
export const ToolBlock = Schema.TaggedStruct("Tool", {
  toolCallId: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["running", "succeeded", "failed"]),
  summary: Schema.NullOr(Schema.String),
});
export type ToolBlock = typeof ToolBlock.Type;

/**
 * A human-in-the-loop gate.
 *
 * `reasonMode` tells the platform renderer how to collect a rejection reason:
 * a modal, a thread reply, or plain text when buttons are unavailable.
 */
export const ApprovalBlock = Schema.TaggedStruct("Approval", {
  approvalId: Schema.String,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  status: Schema.Literals(["pending", "approved", "rejected", "expired", "cancelled"]),
  expiresAt: Schema.NullOr(Schema.Finite),
  canDecide: Schema.Boolean,
  reasonMode: Schema.Literals(["modal", "thread", "text"]),
});
export type ApprovalBlock = typeof ApprovalBlock.Type;

/** A durable output. `inline` is false when the platform cannot preview it. */
export const ArtifactBlock = Schema.TaggedStruct("Artifact", {
  artifactId: Schema.String,
  name: Schema.String,
  url: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  inline: Schema.Boolean,
});
export type ArtifactBlock = typeof ArtifactBlock.Type;

/** A cited source. */
export const CitationBlock = Schema.TaggedStruct("Citation", {
  citationId: Schema.String,
  title: Schema.String,
  url: Schema.String,
  snippet: Schema.NullOr(Schema.String),
});
export type CitationBlock = typeof CitationBlock.Type;

/** A recoverable or terminal error. */
export const ErrorBlock = Schema.TaggedStruct("Error", {
  message: Schema.String,
  code: Schema.NullOr(Schema.String),
});
export type ErrorBlock = typeof ErrorBlock.Type;

/** A handoff to another agent or queue. */
export const HandoffBlock = Schema.TaggedStruct("Handoff", {
  to: Schema.String,
  reason: Schema.NullOr(Schema.String),
});
export type HandoffBlock = typeof HandoffBlock.Type;

/** The final summary of a completed run. */
export const CompletionBlock = Schema.TaggedStruct("Completion", {
  summary: Schema.NullOr(Schema.String),
});
export type CompletionBlock = typeof CompletionBlock.Type;

/** An explicit degradation message shown in the message itself. */
export const NoticeBlock = Schema.TaggedStruct("Notice", {
  message: Schema.String,
});
export type NoticeBlock = typeof NoticeBlock.Type;

/** A visual break, rendered as a separator or divider. */
export const DividerBlock = Schema.TaggedStruct("Divider", {});
export type DividerBlock = typeof DividerBlock.Type;

/** Every semantic block a platform renderer knows. */
export const AgentBlock = Schema.Union([
  HeadingBlock,
  StatusBlock,
  ProgressBlock,
  ToolBlock,
  ApprovalBlock,
  ArtifactBlock,
  CitationBlock,
  ErrorBlock,
  HandoffBlock,
  CompletionBlock,
  NoticeBlock,
  DividerBlock,
]);
export type AgentBlock = typeof AgentBlock.Type;

/** The platform-neutral view of one agent state. */
export const AgentPresentation = Schema.Struct({
  platform: AgentPlatform,
  title: Schema.String,
  status: AgentRunStatus,
  statusLabel: Schema.String,
  activity: Schema.String,
  blocks: Schema.Array(AgentBlock),
  pendingApprovals: Schema.Int,
  /** True when at least one capability forced a fallback. */
  degraded: Schema.Boolean,
  /** Machine-readable copy of every degradation notice. */
  notices: Schema.Array(Schema.String),
});
export type AgentPresentation = typeof AgentPresentation.Type;

const STATUS_LABEL = {
  idle: "Ready",
  running: "Working",
  waiting_approval: "Waiting for approval",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} satisfies Record<AgentRunStatus, string>;

const PLATFORM_LABEL = {
  discord: "Discord",
  slack: "Slack",
} satisfies Record<AgentPlatform, string>;

const clampPercent = (percent: number): number => Math.min(100, Math.max(0, Math.round(percent)));

const progressBar = (percent: number): string => {
  const filled = Math.round(clampPercent(percent) / 10);
  return `[${"#".repeat(filled)}${"-".repeat(10 - filled)}]`;
};

/* Derivation --------------------------------------------------------------- */

const approvalBlock = (approval: AgentApproval, capabilities: AgentCapabilities): ApprovalBlock =>
  ApprovalBlock.make({
    approvalId: approval.id,
    title: approval.title,
    detail: approval.detail,
    status: approval.status,
    expiresAt: approval.expiresAt,
    canDecide: approval.status === "pending" && capabilities.buttons,
    reasonMode: !capabilities.buttons ? "text" : capabilities.modals ? "modal" : "thread",
  });

const toolBlock = (step: AgentStep): ToolBlock =>
  ToolBlock.make({
    toolCallId: step.id,
    name: step.name,
    status: step.status,
    summary: step.summary,
  });

const artifactBlock = (artifact: AgentArtifact, capabilities: AgentCapabilities): ArtifactBlock =>
  ArtifactBlock.make({
    artifactId: artifact.id,
    name: artifact.name,
    url: artifact.url,
    description: artifact.description,
    inline: capabilities.attachments,
  });

const citationBlock = (citation: AgentCitation): CitationBlock =>
  CitationBlock.make({
    citationId: citation.id,
    title: citation.title,
    url: citation.url,
    snippet: citation.snippet,
  });

/**
 * Builds a platform presentation.
 *
 * The same semantic content is produced for every platform; only unsupported
 * controls change shape, and every change is recorded in `notices`.
 */
export const present = (state: AgentState, capabilities: AgentCapabilities): AgentPresentation => {
  const pending = pendingApprovals(state);
  const notices: string[] = [];
  const platform = PLATFORM_LABEL[capabilities.platform];

  if (state.artifacts.length > 0 && !capabilities.attachments) {
    notices.push(`${platform} cannot preview attachments; artifacts are shown as links.`);
  }
  if (pending.length > 0 && !capabilities.modals) {
    notices.push(
      `${platform} has no modal; approve or reject here and reply in the thread to add a reason.`,
    );
  }
  if (pending.length > 0 && !capabilities.buttons) {
    notices.push(`${platform} has no buttons; reply with "approve" or "reject".`);
  }

  const content: Array<AgentBlock> = [
    HeadingBlock.make({ text: state.title }),
    StatusBlock.make({
      status: state.status,
      label: STATUS_LABEL[state.status],
      detail: state.activity === "" ? null : state.activity,
    }),
  ];

  if (state.progress !== null) {
    content.push(
      ProgressBlock.make({
        label: state.progress.label,
        percent: state.progress.percent === null ? null : clampPercent(state.progress.percent),
        bar: state.progress.percent === null ? "" : progressBar(state.progress.percent),
        detail: state.progress.detail,
      }),
    );
  }

  for (const approval of state.approvals) {
    content.push(approvalBlock(approval, capabilities));
  }

  if (state.failure !== null) {
    content.push(ErrorBlock.make({ message: state.failure.message, code: state.failure.code }));
  }
  if (state.handoff !== null) {
    content.push(HandoffBlock.make({ to: state.handoff.to, reason: state.handoff.reason }));
  }
  if (state.status === "completed") {
    content.push(CompletionBlock.make({ summary: state.summary }));
  }

  for (const step of state.steps) content.push(toolBlock(step));
  for (const artifact of state.artifacts) {
    content.push(artifactBlock(artifact, capabilities));
  }
  for (const citation of state.citations) content.push(citationBlock(citation));

  let blocks: Array<AgentBlock> = content;
  let allNotices: ReadonlyArray<string> = notices;
  const available = Math.max(1, capabilities.maxBlocks - notices.length);
  if (content.length > available) {
    // Keep the status/header blocks and drop the oldest activity, not the
    // newest: a live run must show what just happened.
    const headerCount =
      2 +
      (state.progress === null ? 0 : 1) +
      state.approvals.length +
      (state.failure === null ? 0 : 1) +
      (state.handoff === null ? 0 : 1) +
      (state.status === "completed" ? 1 : 0);
    const capacity = Math.max(1, available - 1);
    const header = content.slice(0, Math.min(headerCount, capacity));
    const activity = content.slice(headerCount);
    const room = Math.max(0, capacity - header.length);
    const kept =
      room === 0 ? header : [...header, ...activity.slice(Math.max(0, activity.length - room))];
    const dropped = content.length - kept.length;
    const message = `${dropped} more updates are not shown (${platform} limit ${capabilities.maxBlocks} blocks).`;
    allNotices = [...notices, message];
    blocks = [...kept, NoticeBlock.make({ message })];
  }

  const noticeBlocks = notices.map((message) => NoticeBlock.make({ message }));
  return {
    platform: capabilities.platform,
    title: state.title,
    status: state.status,
    statusLabel: STATUS_LABEL[state.status],
    activity: state.activity,
    blocks: [...blocks, ...noticeBlocks],
    pendingApprovals: pending.length,
    degraded: allNotices.length > 0,
    notices: allNotices,
  };
};

/** Presents a state for a built-in platform. */
export const presentFor = (platform: AgentPlatform, state: AgentState): AgentPresentation =>
  present(state, capabilitiesFor(platform));

/** A renderer that only needs a presentation and emits decision messages. */
export interface AgentRenderOptions<Msg> {
  readonly onDecision: (input: {
    readonly approvalId: string;
    readonly decision: "approve" | "reject";
  }) => Msg;
}

/** Human-readable label for a block's status, shared by platform renderers. */
export const toolStatusLabel = (status: ToolBlock["status"]): string =>
  Match.value(status).pipe(
    Match.when("running", () => "running"),
    Match.when("succeeded", () => "done"),
    Match.when("failed", () => "failed"),
    Match.exhaustive,
  );
