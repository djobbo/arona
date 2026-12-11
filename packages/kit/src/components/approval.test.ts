import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Approval from "./approval";
import { ApprovalComponent as DiscordApproval } from "../discord/approval";
import { ApprovalComponent as SlackApproval } from "../slack/approval";
import { clickDiscord, clickSlack, findButton, texts } from "../testing";

const props: Approval.Props = {
  title: "Deploy to production",
  requestedBy: "Ada",
  reason: "Release 2.0",
};

describe("Approval spec", () => {
  it("decides once and carries the current comment", () => {
    const start = Approval.init(props);
    const decided = Approval.transition(start, Approval.Message.ClickedApprove());
    expect(decided.model.status).toBe("approved");
    expect(decided.events).toEqual([Approval.Event.Approved({ comment: null })]);
    expect(Approval.transition(decided.model, Approval.Message.ClickedReject()).events).toEqual([]);
  });

  it("opens the comment draft and records a trimmed comment", () => {
    const drafting = Approval.transition(Approval.init(props), Approval.Message.ClickedComment());
    expect(drafting.model.drafting).toBe(true);
    expect(drafting.events).toEqual([]);

    const commented = Approval.transition(
      drafting.model,
      Approval.Message.Commented({ comment: "  LGTM  " }),
    );
    expect(commented.model.comment).toBe("LGTM");
    expect(commented.model.drafting).toBe(false);
    expect(commented.events).toEqual([Approval.Event.Commented({ comment: "LGTM" })]);

    const approved = Approval.transition(commented.model, Approval.Message.ClickedApprove());
    expect(approved.events).toEqual([Approval.Event.Approved({ comment: "LGTM" })]);
  });

  it("ignores a comment after a decision", () => {
    const approved = Approval.transition(
      Approval.init(props),
      Approval.Message.ClickedApprove(),
    ).model;
    expect(
      Approval.transition(approved, Approval.Message.Commented({ comment: "late" })).model,
    ).toBe(approved);
  });

  it("labels the outcome", () => {
    expect(Approval.outcome(Approval.init(props))).toBeUndefined();
    expect(Approval.outcome({ ...Approval.init(props), status: "approved" })).toBe("Approved.");
    expect(Approval.outcome({ ...Approval.init(props), status: "rejected" })).toBe("Rejected.");
  });
});

describe("Approval on a fake Discord channel", () => {
  it.effect("opens a comment modal and approves", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordApproval, props);
      expect(texts(root.host)).toContain("Requested by Ada");
      expect(yield* clickDiscord(root.host, "Add comment")).toBe(true);
      const modal = root.host.nodes().find((node) => node.tag === "modal");
      expect(modal).toBeDefined();
      expect(yield* clickDiscord(root.host, "Approve")).toBe(true);
      expect(texts(root.host)).toContain("Approved.");
    }),
  );
});

describe("Approval on a fake Slack channel", () => {
  it.effect("rejects and leaves comment entry to the host", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackApproval, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(Option.isNone(findButton(root.host, "Add comment"))).toBe(true);
      expect(yield* clickSlack(root.host, "Reject")).toBe(true);
      expect(texts(root.host)).toContain("Rejected.");
    }),
  );
});
