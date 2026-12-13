import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Confirm from "./confirm";
import { ConfirmComponent as DiscordConfirm } from "../discord/confirm";
import { ConfirmComponent as SlackConfirm } from "../slack/confirm";
import { clickDiscord, clickSlack, texts } from "../testing";

const props: Confirm.Props = { prompt: "Delete #general?", destructive: true };
const idle = Confirm.init(props);

describe("Confirm spec", () => {
  it("reports one event per decision", () => {
    expect(Confirm.transition(idle, Confirm.Message.ClickedConfirm())).toEqual({
      model: { status: "confirmed" },
      events: [Confirm.Event.Confirmed()],
    });
    expect(Confirm.transition(idle, Confirm.Message.ClickedCancel())).toEqual({
      model: { status: "cancelled" },
      events: [Confirm.Event.Cancelled()],
    });
  });

  it("absorbs repeated or conflicting decisions", () => {
    const confirmed = { status: "confirmed" as const };
    expect(Confirm.transition(confirmed, Confirm.Message.ClickedCancel())).toEqual({
      model: confirmed,
      events: [],
    });
    expect(Confirm.transition(confirmed, Confirm.Message.ClickedConfirm()).events).toEqual([]);
  });

  it("labels the outcome and controls", () => {
    expect(Confirm.confirmLabel(props)).toBe("Confirm");
    expect(Confirm.cancelLabel(props)).toBe("Cancel");
    expect(Confirm.outcome(idle)).toBeUndefined();
    expect(Confirm.outcome({ status: "confirmed" })).toBe("Confirmed.");
    expect(Confirm.outcome({ status: "cancelled" })).toBe("Cancelled.");
  });
});

describe("Confirm on a fake Discord channel", () => {
  it.effect("cancels through the fake channel and reports the outcome", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordConfirm, props);
      expect(texts(root.host)).toContain("Delete #general?");
      expect(yield* clickDiscord(root.host, "Cancel")).toBe(true);
      expect(texts(root.host)).toContain("Cancelled.");
      expect(channel.edits.length).toBeGreaterThan(0);
    }),
  );
});

describe("Confirm on a fake Slack channel", () => {
  it.effect("confirms through the fake channel and reports the outcome", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackConfirm, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(yield* clickSlack(root.host, "Confirm")).toBe(true);
      expect(texts(root.host)).toContain("Confirmed.");
      expect(client.updated.length).toBeGreaterThan(0);
    }),
  );
});
