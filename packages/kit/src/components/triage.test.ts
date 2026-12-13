import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Triage from "./triage";
import { TriageComponent as DiscordTriage } from "../discord/triage";
import { TriageComponent as SlackTriage } from "../slack/triage";
import { clickDiscord, clickSlack, texts } from "../testing";

const props: Triage.Props = {
  ticket: {
    id: "42",
    title: "Cannot sign in",
    requester: "Ada",
    priority: "high",
    category: "auth",
  },
  assignees: [
    { id: "ada", label: "Ada" },
    { id: "grace", label: "Grace" },
  ],
};

describe("Triage spec", () => {
  it("assigns a declared assignee and ignores unknown ones", () => {
    const start = Triage.init(props);
    const assigned = Triage.transition(
      start,
      Triage.Message.ClickedAssign({ assigneeId: "grace" }),
      props,
    );
    expect(assigned.model.status).toBe("assigned");
    expect(assigned.model.assigneeId).toBe("grace");
    expect(assigned.events).toEqual([Triage.Event.Assigned({ assigneeId: "grace" })]);
    expect(
      Triage.transition(start, Triage.Message.ClickedAssign({ assigneeId: "nobody" }), props).model,
    ).toBe(start);
  });

  it("escalates once and absorbs a second escalation", () => {
    const escalated = Triage.transition(
      Triage.init(props),
      Triage.Message.ClickedEscalate(),
      props,
    );
    expect(escalated.model.escalated).toBe(true);
    expect(escalated.events).toEqual([Triage.Event.Escalated()]);
    expect(
      Triage.transition(escalated.model, Triage.Message.ClickedEscalate(), props).events,
    ).toEqual([]);
  });

  it("makes resolve terminal until a reopen", () => {
    const resolved = Triage.transition(Triage.init(props), Triage.Message.ClickedResolve(), props);
    expect(resolved.model.status).toBe("resolved");
    expect(resolved.events).toEqual([Triage.Event.Resolved()]);
    expect(
      Triage.transition(resolved.model, Triage.Message.ClickedAssign({ assigneeId: "ada" }), props)
        .model,
    ).toBe(resolved.model);

    const reopened = Triage.transition(resolved.model, Triage.Message.ClickedReopen(), props);
    expect(reopened.model).toEqual({ status: "open", assigneeId: null, escalated: false });
    expect(reopened.events).toEqual([Triage.Event.Reopened()]);
  });

  it("describes the card", () => {
    const assigned = Triage.transition(
      Triage.init(props),
      Triage.Message.ClickedAssign({ assigneeId: "ada" }),
      props,
    ).model;
    expect(Triage.statusLine(assigned, props)).toBe("#42 · high · assigned · Ada");
    expect(Triage.resolveLabel(assigned)).toBe("Resolve");
    expect(Triage.resolveLabel({ ...assigned, status: "resolved" })).toBe("Reopen");
  });
});

describe("Triage on a fake Discord channel", () => {
  it.effect("assigns, resolves and reopens", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordTriage, props);
      expect(texts(root.host)).toContain("#42 · high · open · Unassigned");
      expect(yield* clickDiscord(root.host, "Assign Ada")).toBe(true);
      expect(texts(root.host)).toContain("#42 · high · assigned · Ada");
      expect(yield* clickDiscord(root.host, "Resolve")).toBe(true);
      expect(texts(root.host)).toContain("#42 · high · resolved · Ada");
      expect(yield* clickDiscord(root.host, "Reopen")).toBe(true);
      expect(texts(root.host)).toContain("#42 · high · open · Unassigned");
    }),
  );
});

describe("Triage on a fake Slack channel", () => {
  it.effect("escalates", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackTriage, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(yield* clickSlack(root.host, "Escalate")).toBe(true);
      expect(texts(root.host)).toContain("#42 · high · escalated · Unassigned");
    }),
  );
});
