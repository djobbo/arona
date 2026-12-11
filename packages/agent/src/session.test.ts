import { MemoryStore, MessageSessionStore, type MessageSession } from "@arona/core";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "@effect/vitest";
import {
  ApprovalAlreadyExists,
  ApprovalStale,
  AgentChannelError,
  AgentFinished,
  AgentSessionNotFound,
  AgentStateInvalid,
} from "./errors";
import { ArtifactEvent, CitationEvent, ToolCallEvent, ToolResultEvent } from "./event";
import { AgentSession } from "./session";
import { recordingChannel } from "./testing";
import { ApprovalBlock, presentFor } from "./presentation";

const Now = 1_700_000_000_000;

const layer = Layer.merge(MemoryStore.layer(), TestClock.layer());

const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(layer));

const recordOf = (id: string) =>
  Effect.gen(function* () {
    const store = yield* MessageSessionStore;
    const found = yield* store.get(id);
    expect(Option.isSome(found)).toBe(true);
    return Option.getOrThrow(found);
  });

describe("AgentSession", () => {
  it.effect("runs tools, streams progress and completes", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const channel = recordingChannel("discord");
      const session = yield* AgentSession.make({ title: "Release notes", channel });

      yield* session.start({ detail: "Reading commits" });
      yield* session.progress({ label: "Summarising", percent: 40 });
      yield* session.emit(ToolCallEvent.make({ toolCallId: "t1", name: "git.log" }));
      yield* session.emit(
        ToolResultEvent.make({
          toolCallId: "t1",
          ok: true,
          summary: "12 commits",
        }),
      );
      yield* session.emit(
        CitationEvent.make({
          citationId: "c1",
          title: "Changelog",
          url: "https://example.com/changelog",
        }),
      );
      yield* session.emit(
        ArtifactEvent.make({
          artifactId: "a1",
          name: "release-notes.md",
          url: "https://example.com/release-notes.md",
        }),
      );
      const state = yield* session.complete({ summary: "Drafted release notes" });

      expect(state.status).toBe("completed");
      expect(state.steps[0]?.status).toBe("succeeded");
      expect(state.steps[0]?.summary).toBe("12 commits");
      expect(state.artifacts[0]?.name).toBe("release-notes.md");
      expect(state.citations[0]?.url).toBe("https://example.com/changelog");
      expect(state.progress).toBeNull();

      const record = yield* recordOf(session.id);
      expect(record.message?.id).toBe(`agent-message-${session.id}`);
      expect(channel.opened).toHaveLength(1);
      expect(channel.updated.at(-1)?.status).toBe("completed");
    }).pipe(provide),
  );

  it.effect("persists the run document in the message session props", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        id: "persisted",
        title: "Draft",
        channel: recordingChannel("discord"),
      });
      yield* session.start();

      const record = yield* recordOf("persisted");
      expect(record.component).toBe("agent");
      expect(record.version).toBeGreaterThan(0);
      expect(record.props).toMatchObject({ agent: { id: "persisted", status: "running" } });
      expect(record.message?.id).toBe("agent-message-persisted");
    }).pipe(provide),
  );

  it.effect("accepts an approval and returns to running", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const channel = recordingChannel("discord");
      const session = yield* AgentSession.make({ title: "Ship it", channel });
      yield* session.start();
      yield* session.requestApproval({
        approvalId: "a1",
        title: "Send the announcement",
        detail: "To the whole workspace",
      });

      expect((yield* session.state).status).toBe("waiting_approval");
      const result = yield* session.approve({
        approvalId: "a1",
        actor: "u1",
        source: "discord",
        reason: "looks good",
      });
      expect(result.outcome).toBe("accepted");

      const state = yield* session.state;
      expect(state.status).toBe("running");
      expect(state.approvals[0]?.status).toBe("approved");
      expect(state.approvals[0]?.decisions).toHaveLength(1);
      expect(state.approvals[0]?.decisions[0]?.reason).toBe("looks good");
      expect(state.audit.map((entry) => entry.action)).toEqual(["requested", "approved"]);
      expect((yield* session.presentation).pendingApprovals).toBe(0);
    }).pipe(provide),
  );

  it.effect("records a rejection as a first-class decision", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Delete data",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Delete the bucket" });

      const result = yield* session.reject({
        approvalId: "a1",
        actor: "u2",
        source: "discord",
      });
      expect(result.outcome).toBe("accepted");
      const state = yield* session.state;
      expect(state.status).toBe("running");
      expect(state.approvals[0]?.status).toBe("rejected");
      expect(state.audit.at(-1)?.action).toBe("rejected");
    }).pipe(provide),
  );

  it.effect("treats a repeated decision as a duplicate without writing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const channel = recordingChannel("discord");
      const session = yield* AgentSession.make({ title: "Approve twice", channel });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });

      const first = yield* session.approve({
        approvalId: "a1",
        actor: "u1",
        source: "discord",
      });
      const version = yield* session.version;
      const revision = (yield* session.state).revision;
      const paints = channel.updated.length;
      const second = yield* session.approve({
        approvalId: "a1",
        actor: "u1",
        source: "discord",
      });

      expect(first.outcome).toBe("accepted");
      expect(second.outcome).toBe("duplicate");
      expect(yield* session.version).toBe(version);
      expect((yield* session.state).revision).toBe(revision);
      expect((yield* session.state).approvals[0]?.decisions).toHaveLength(1);
      expect(channel.updated).toHaveLength(paints);
    }).pipe(provide),
  );

  it.effect("refuses a different decision after one landed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Stale decision",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });
      yield* session.approve({ approvalId: "a1", actor: "u1", source: "discord" });

      const error = yield* session
        .reject({ approvalId: "a1", actor: "u2", source: "discord" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ApprovalStale);
      expect(error).toMatchObject({
        approvalId: "a1",
        status: "approved",
        reason: "already-decided",
      });
      expect((yield* session.state).approvals[0]?.status).toBe("approved");
    }).pipe(provide),
  );

  it.effect("expires an approval past its deadline", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Timeout",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({
        approvalId: "a1",
        title: "Proceed",
        expiresAt: Now + 1_000,
      });
      yield* TestClock.setTime(Now + 2_000);

      const error = yield* session
        .approve({ approvalId: "a1", actor: "u1", source: "discord" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ApprovalStale);
      expect(error).toMatchObject({ reason: "expired", status: "expired" });

      const state = yield* session.state;
      expect(state.approvals[0]?.status).toBe("expired");
      expect(state.audit.map((entry) => entry.action)).toEqual(["requested", "expired"]);
      expect(state.status).toBe("running");
    }).pipe(provide),
  );

  it.effect("cancels a pending approval and refuses later decisions", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Cancel",
        channel: recordingChannel("slack"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });
      yield* session.cancelApproval({
        approvalId: "a1",
        actor: "u1",
        source: "slack",
        reason: "run moved on",
      });

      expect((yield* session.state).approvals[0]?.status).toBe("cancelled");
      const error = yield* session
        .approve({ approvalId: "a1", actor: "u2", source: "slack" })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ reason: "cancelled" });
    }).pipe(provide),
  );

  it.effect("resumes after a restart and keeps the approval history", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const firstChannel = recordingChannel("discord");
      const first = yield* AgentSession.make({ title: "Resume me", channel: firstChannel });
      yield* first.start();
      yield* first.emit(ToolCallEvent.make({ toolCallId: "t1", name: "search" }));
      yield* first.requestApproval({
        approvalId: "a1",
        title: "Send the report",
        expiresAt: Now + 60_000,
      });
      const before = yield* first.state;

      const secondChannel = recordingChannel("slack");
      const resumed = yield* AgentSession.resume(first.id, { channel: secondChannel });

      const after = yield* resumed.state;
      expect(after).toEqual(before);
      expect(resumed.id).toBe(first.id);
      expect(resumed.message.id).toBe(first.message.id);
      expect(secondChannel.opened).toHaveLength(0);
      expect(secondChannel.updated).toHaveLength(1);
      expect(secondChannel.updated[0]?.platform).toBe("slack");

      const decision = yield* resumed.approve({
        approvalId: "a1",
        actor: "u9",
        source: "slack",
      });
      expect(decision.outcome).toBe("accepted");

      const error = yield* first
        .reject({ approvalId: "a1", actor: "u1", source: "discord" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ApprovalStale);
      expect(error).toMatchObject({ reason: "already-decided" });
      expect((yield* resumed.state).approvals[0]?.decisions).toHaveLength(1);
    }).pipe(provide),
  );

  it.effect("expires approvals that timed out while the process was down", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const first = yield* AgentSession.make({
        title: "Down for a while",
        channel: recordingChannel("discord"),
      });
      yield* first.start();
      yield* first.requestApproval({
        approvalId: "a1",
        title: "Proceed",
        expiresAt: Now + 1_000,
      });

      yield* TestClock.setTime(Now + 5_000);
      const resumed = yield* AgentSession.resume(first.id, {
        channel: recordingChannel("discord"),
      });
      const state = yield* resumed.state;
      expect(state.approvals[0]?.status).toBe("expired");
      expect(state.audit.at(-1)?.action).toBe("expired");
    }).pipe(provide),
  );

  it.effect("keeps concurrent identical decisions idempotent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Concurrent presses",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });

      const results = yield* Effect.all(
        [
          session.approve({ approvalId: "a1", actor: "u1", source: "discord" }),
          session.approve({ approvalId: "a1", actor: "u1", source: "discord" }),
        ],
        { concurrency: "unbounded" },
      );
      expect(results.map((result) => result.outcome).sort()).toEqual(["accepted", "duplicate"]);
      expect((yield* session.state).approvals[0]?.decisions).toHaveLength(1);
    }).pipe(provide),
  );

  it.effect("refuses activity after the run completes", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Finished",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.complete();

      const error = yield* session.progress({ label: "more" }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AgentFinished);
      expect(error).toMatchObject({ status: "completed" });
    }).pipe(provide),
  );

  it.effect("fails a run and cancels pending approvals", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Failing",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });
      const state = yield* session.fail({ message: "Tool crashed", code: "tool/crash" });

      expect(state.status).toBe("failed");
      expect(state.failure).toMatchObject({ message: "Tool crashed", code: "tool/crash" });
      expect(state.approvals[0]?.status).toBe("cancelled");
      expect(state.audit.at(-1)?.action).toBe("cancelled");
    }).pipe(provide),
  );

  it.effect("rejects a duplicate approval id", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Duplicate id",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Proceed" });
      const error = yield* session
        .requestApproval({ approvalId: "a1", title: "Proceed again" })
        .pipe(Effect.flip);
      expect(error).toBeInstanceOf(ApprovalAlreadyExists);
    }).pipe(provide),
  );

  it.effect("fails to resume an unknown session", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const error = yield* AgentSession.resume("missing", {
        channel: recordingChannel("discord"),
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AgentSessionNotFound);
    }).pipe(provide),
  );

  it.effect("fails to resume a record with corrupt props", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const store = yield* MessageSessionStore;
      const now = yield* Clock.currentTimeMillis;
      const record: MessageSession = {
        id: "corrupt",
        version: 0,
        status: "pending",
        component: "agent",
        build: "",
        props: { nope: true },
        ephemeral: false,
        createdAt: now,
        updatedAt: now,
      };
      yield* store.create(record).pipe(Effect.orDie);

      const error = yield* AgentSession.resume("corrupt", {
        channel: recordingChannel("discord"),
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AgentStateInvalid);
    }).pipe(provide),
  );

  it.effect("closes the record when the channel cannot open the message", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const error = yield* AgentSession.make({
        id: "fail-open",
        title: "No message",
        channel: recordingChannel("discord", { failOpen: true }),
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(AgentChannelError);

      const record = yield* recordOf("fail-open");
      expect(record.status).toBe("closed");
    }).pipe(provide),
  );

  it.effect("degrades Slack presentation where the vocabulary differs", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Now);
      const session = yield* AgentSession.make({
        title: "Cross-platform",
        channel: recordingChannel("discord"),
      });
      yield* session.start();
      yield* session.requestApproval({ approvalId: "a1", title: "Publish" });
      yield* session.emit(
        ArtifactEvent.make({
          artifactId: "a1",
          name: "report.pdf",
          url: "https://example.com/report.pdf",
        }),
      );
      const state = yield* session.state;

      const discord = presentFor("discord", state);
      const slack = presentFor("slack", state);
      expect(discord.degraded).toBe(false);
      expect(slack.degraded).toBe(true);
      expect(slack.notices.some((notice) => notice.includes("attachments"))).toBe(true);
      expect(slack.notices.some((notice) => notice.includes("modal"))).toBe(true);

      const discordApprovals = discord.blocks.filter(Schema.is(ApprovalBlock));
      const slackApprovals = slack.blocks.filter(Schema.is(ApprovalBlock));
      expect(discordApprovals[0]?.reasonMode).toBe("modal");
      expect(slackApprovals[0]?.reasonMode).toBe("thread");
      expect(discordApprovals[0]?.canDecide).toBe(true);
      expect(slackApprovals[0]?.canDecide).toBe(true);
    }).pipe(provide),
  );
});
