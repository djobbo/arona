import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ArtifactEvent, ProgressEvent, ToolCallEvent, ApprovalRequestedEvent } from "./event";
import {
  ApprovalBlock,
  ArtifactBlock,
  NoticeBlock,
  ProgressBlock,
  ToolBlock,
  presentFor,
} from "./presentation";
import { emptyState, foldEvent, requestApprovalInState, type AgentState } from "./state";

const at = 1_700_000_000_000;

const withApprovalAndArtifact = (): AgentState => {
  const base = emptyState("run-1", "Cross-platform agent", at);
  const requested =
    requestApprovalInState(
      base,
      { approvalId: "a1", title: "Publish the report", detail: "Two channels" },
      at + 1,
    ) ?? base;
  return foldEvent(
    requested,
    ArtifactEvent.make({
      artifactId: "artifact-1",
      name: "report.pdf",
      url: "https://example.com/report.pdf",
      mediaType: "application/pdf",
    }),
    at + 2,
  );
};

const withManySteps = (count: number): AgentState => {
  let state = emptyState("run-2", "Long run", at);
  for (let index = 0; index < count; index += 1) {
    state = foldEvent(
      state,
      ToolCallEvent.make({
        toolCallId: `tool-${index}`,
        name: `tool-${index}`,
      }),
      at + index + 1,
    );
  }
  return state;
};

describe("presentation", () => {
  it("renders the same semantics on Discord without degrading", () => {
    const presentation = presentFor("discord", withApprovalAndArtifact());
    expect(presentation.degraded).toBe(false);
    expect(presentation.notices).toEqual([]);

    const approvals = presentation.blocks.filter(Schema.is(ApprovalBlock));
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      approvalId: "a1",
      status: "pending",
      canDecide: true,
      reasonMode: "modal",
    });

    const artifacts = presentation.blocks.filter(Schema.is(ArtifactBlock));
    expect(artifacts[0]).toMatchObject({ name: "report.pdf", inline: true });
  });

  it("degrades Slack attachments and rejection reasons explicitly", () => {
    const presentation = presentFor("slack", withApprovalAndArtifact());
    expect(presentation.degraded).toBe(true);
    expect(presentation.notices).toHaveLength(2);
    expect(presentation.notices[0]).toContain("attachments");
    expect(presentation.notices[1]).toContain("modal");

    const approvals = presentation.blocks.filter(Schema.is(ApprovalBlock));
    expect(approvals[0]).toMatchObject({
      approvalId: "a1",
      canDecide: true,
      reasonMode: "thread",
    });

    const artifacts = presentation.blocks.filter(Schema.is(ArtifactBlock));
    expect(artifacts[0]).toMatchObject({
      name: "report.pdf",
      url: "https://example.com/report.pdf",
      inline: false,
    });
  });

  it("can render an approval after it is decided", () => {
    const state = withApprovalAndArtifact();
    const decided = {
      ...state,
      approvals: state.approvals.map((approval) => ({
        ...approval,
        status: "approved" as const,
      })),
    };
    const presentation = presentFor("discord", decided);
    const approvals = presentation.blocks.filter(Schema.is(ApprovalBlock));
    expect(approvals[0]?.canDecide).toBe(false);
  });

  it("truncates to the platform block limit and says so", () => {
    const state = withManySteps(80);
    const discord = presentFor("discord", state);
    const slack = presentFor("slack", state);

    expect(discord.blocks.length).toBeLessThanOrEqual(35);
    expect(slack.blocks.length).toBeLessThanOrEqual(45);
    expect(discord.blocks.filter(Schema.is(NoticeBlock))[0]?.message).toContain(
      "more updates are not shown",
    );
    expect(slack.notices.some((notice) => notice.includes("more updates"))).toBe(true);
    // The newest activity survives truncation; the oldest is the dropped tail.
    const tools = discord.blocks.filter(Schema.is(ToolBlock));
    expect(tools.some((block) => block.toolCallId === "tool-79")).toBe(true);
    expect(tools.some((block) => block.toolCallId === "tool-0")).toBe(false);
  });

  it("keeps a plain-text progress bar for platforms without a progress primitive", () => {
    const state = foldEvent(
      emptyState("run-3", "Progress", at),
      ProgressEvent.make({ label: "Indexing", percent: 42 }),
      at + 1,
    );
    for (const platform of ["discord", "slack"] as const) {
      const progress = presentFor(platform, state).blocks.filter(Schema.is(ProgressBlock));
      expect(progress[0]).toMatchObject({ percent: 42, label: "Indexing" });
      expect(progress[0]?.bar).toBe("[####------]");
    }
  });

  it("accepts an approval request event as the same document shape", () => {
    const state = foldEvent(
      emptyState("run-4", "Event replay", at),
      ApprovalRequestedEvent.make({ approvalId: "replay", title: "Replay" }),
      at + 1,
    );
    expect(state.status).toBe("waiting_approval");
    expect(presentFor("slack", state).pendingApprovals).toBe(1);
  });
});
