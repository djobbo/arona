import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Wizard from "./wizard";
import { WizardComponent as DiscordWizard } from "../discord/wizard";
import { WizardComponent as SlackWizard } from "../slack/wizard";
import { clickDiscord, clickSlack, texts } from "../testing";

const props: Wizard.Props = {
  steps: [
    {
      id: "plan",
      title: "Choose a plan",
      choices: [
        { id: "team", label: "Team" },
        { id: "business", label: "Business" },
      ],
    },
    {
      id: "region",
      title: "Choose a region",
      required: false,
      choices: [
        { id: "eu", label: "Europe" },
        { id: "us", label: "United States" },
      ],
    },
  ],
};

describe("Wizard spec", () => {
  it("validates a required step before advancing", () => {
    const start = Wizard.init(props);
    const blocked = Wizard.transition(start, Wizard.Message.ClickedNext(), props);
    expect(blocked.model.step).toBe(0);
    expect(blocked.model.error).toBe(Wizard.missingAnswer);

    const chosen = Wizard.transition(
      start,
      Wizard.Message.Chose({ step: 0, choiceId: "team" }),
      props,
    );
    const advanced = Wizard.transition(chosen.model, Wizard.Message.ClickedNext(), props);
    expect(advanced.model.step).toBe(1);
    expect(advanced.model.error).toBeNull();
  });

  it("completes on the last step and reports the answers", () => {
    const atLast: Wizard.Model = {
      step: 1,
      answers: ["team", null],
      status: "editing",
      error: null,
    };
    const completed = Wizard.transition(atLast, Wizard.Message.ClickedNext(), props);
    expect(completed.model.status).toBe("completed");
    expect(completed.events).toEqual([Wizard.Event.Completed({ answers: ["team", null] })]);
    expect(
      Wizard.transition(completed.model, Wizard.Message.ClickedCancel(), props).events,
    ).toEqual([]);
  });

  it("goes back within range and ignores a stale choice", () => {
    const start = Wizard.init(props);
    expect(Wizard.transition(start, Wizard.Message.ClickedBack(), props).model.step).toBe(0);
    const stale = Wizard.transition(
      start,
      Wizard.Message.Chose({ step: 1, choiceId: "eu" }),
      props,
    );
    expect(stale.model.answers).toEqual([null, null]);
    const later: Wizard.Model = { ...start, step: 1 };
    const back = Wizard.transition(later, Wizard.Message.ClickedBack(), props);
    expect(back.model.step).toBe(0);
  });

  it("cancels once", () => {
    const start = Wizard.init(props);
    const cancelled = Wizard.transition(start, Wizard.Message.ClickedCancel(), props);
    expect(cancelled.model.status).toBe("cancelled");
    expect(cancelled.events).toEqual([Wizard.Event.Cancelled()]);
    expect(
      Wizard.transition(cancelled.model, Wizard.Message.ClickedCancel(), props).events,
    ).toEqual([]);
  });

  it("labels progress and the last action", () => {
    const start = Wizard.init(props);
    expect(Wizard.progress(start, props)).toBe("Step 1 of 2");
    expect(Wizard.nextLabel(start, props)).toBe("Next");
    expect(Wizard.nextLabel({ ...start, step: 1 }, props)).toBe("Finish");
  });
});

describe("Wizard on a fake Discord channel", () => {
  it.effect("chooses, advances and finishes", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordWizard, props);
      expect(yield* clickDiscord(root.host, "Team")).toBe(true);
      expect(yield* clickDiscord(root.host, "Next")).toBe(true);
      expect(texts(root.host)).toContain("Step 2 of 2");
      expect(yield* clickDiscord(root.host, "Finish")).toBe(true);
      const after = texts(root.host);
      expect(after).toContain("Completed.");
      expect(after).toContain("Choose a plan: Team");
    }),
  );

  it.effect("blocks Next until a required choice is made", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordWizard, props);
      expect(yield* clickDiscord(root.host, "Next")).toBe(true);
      expect(texts(root.host)).toContain(Wizard.missingAnswer);
    }),
  );
});

describe("Wizard on a fake Slack channel", () => {
  it.effect("cancels from the first step", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackWizard, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(yield* clickSlack(root.host, "Cancel")).toBe(true);
      expect(texts(root.host)).toContain("Cancelled.");
    }),
  );
});
