import { describe, expect, it } from "@effect/vitest";
import {
  ApprovalRequestedEvent,
  CompletedEvent,
  ErrorEvent,
  StatusEvent,
  ToolCallEvent,
  ToolResultEvent,
} from "./event";
import { emptyState, foldEvent } from "./state";

const at = 1_000;

describe("agent state replay", () => {
  it("keeps one step for a repeated tool call and settles it", () => {
    let state = emptyState("run-1", "Run", at);
    const call = ToolCallEvent.make({ toolCallId: "t1", name: "search" });
    state = foldEvent(state, call, at + 1);
    state = foldEvent(state, call, at + 2);
    state = foldEvent(
      state,
      ToolResultEvent.make({ toolCallId: "t1", ok: true, summary: "done" }),
      at + 3,
    );

    expect(state.steps).toHaveLength(1);
    expect(state.steps[0]?.status).toBe("succeeded");
  });

  it("does not reopen a completed run", () => {
    let state = emptyState("run-2", "Run", at);
    state = foldEvent(state, CompletedEvent.make({ summary: "done" }), at + 1);
    state = foldEvent(state, StatusEvent.make({ status: "running" }), at + 2);
    state = foldEvent(
      state,
      ApprovalRequestedEvent.make({ approvalId: "a1", title: "Ship?" }),
      at + 3,
    );

    expect(state.status).toBe("completed");
    expect(state.approvals).toHaveLength(0);
  });

  it("clears a recoverable error when the run completes", () => {
    let state = emptyState("run-3", "Run", at);
    state = foldEvent(state, ErrorEvent.make({ message: "rate limited", code: "429" }), at + 1);
    expect(state.failure?.message).toBe("rate limited");
    state = foldEvent(state, CompletedEvent.make({ summary: "finished" }), at + 2);

    expect(state.status).toBe("completed");
    expect(state.failure).toBeNull();
  });
});
