import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Sla from "./sla";
import { SlaComponent as DiscordSla } from "../discord/sla";
import { SlaComponent as SlackSla } from "../slack/sla";
import { texts } from "../testing";

const now = 1_700_000_000_000;

describe("SLA spec", () => {
  it("computes remaining time and expiry", () => {
    const model = Sla.init({ deadline: now + 90_000, now });
    expect(Sla.remainingMs(model)).toBe(90_000);
    expect(Sla.isExpired(model)).toBe(false);
    expect(Sla.caption(model, { deadline: model.deadline, now })).toBe("SLA: 1m 30s remaining");
    const ticked = Sla.transition(model, Sla.Message.Ticked({ now: now + 120_000 }));
    expect(Sla.remainingMs(ticked)).toBe(0);
    expect(Sla.isExpired(ticked)).toBe(true);
    expect(Sla.caption(ticked, { deadline: model.deadline, now: now + 120_000 })).toBe(
      "SLA expired",
    );
  });

  it("formats the two largest units", () => {
    expect(Sla.formatRemaining(0)).toBe("0s");
    expect(Sla.formatRemaining(1_500)).toBe("1s");
    expect(Sla.formatRemaining(61_000)).toBe("1m 1s");
    expect(Sla.formatRemaining(3_600_000)).toBe("1h 0m");
    expect(Sla.formatRemaining(90_000_000)).toBe("1d 1h");
  });

  it("marks a deadline inside the warning window", () => {
    const model = Sla.init({ deadline: now + 60_000, now });
    expect(Sla.urgency(model, { deadline: model.deadline, now })).toBe("ok");
    expect(Sla.urgency(model, { deadline: model.deadline, now, warningMs: 120_000 })).toBe(
      "warning",
    );
    expect(Sla.urgency({ deadline: now, now }, { deadline: now, now, warningMs: 120_000 })).toBe(
      "expired",
    );
  });

  it("resumes from a durable session expiry", () => {
    expect(Sla.fromSession({}, now)).toBeUndefined();
    expect(Sla.fromSession({ expiresAt: now + 5_000 }, now)).toEqual({
      deadline: now + 5_000,
      now,
    });
    expect(
      Sla.fromSession({ expiresAt: now + 5_000 }, now, { label: "Response", tickEveryMs: 1_000 }),
    ).toEqual({ deadline: now + 5_000, now, label: "Response", tickEveryMs: 1_000 });
  });

  it("starts a clock subscription only while a tick is configured and time remains", () => {
    const props: Sla.Props = { deadline: now + 60_000, now, tickEveryMs: 1_000 };
    const model = Sla.init(props);
    expect(Sla.tickSubscriptions(model, props)).toHaveLength(1);
    expect(
      Sla.tickSubscriptions(Sla.init({ ...props, tickEveryMs: undefined }), {
        ...props,
        tickEveryMs: undefined,
      }),
    ).toHaveLength(0);
    const expired = Sla.init({ ...props, deadline: now });
    expect(Sla.tickSubscriptions(expired, props)).toHaveLength(0);
  });
});

describe("SLA on a fake Discord channel", () => {
  it.effect("renders the countdown", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordSla, {
        deadline: now + 90_000,
        now,
      });
      expect(texts(root.host)).toContain("SLA: 1m 30s remaining");
    }),
  );
});

describe("SLA on a fake Slack channel", () => {
  it.effect("warns when the deadline is near", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackSla, {
        deadline: now + 60_000,
        now,
        warningMs: 120_000,
      }).pipe(Effect.provideService(SlackWebClient, client));
      expect(texts(root.host)).toContain("Due soon.");
    }),
  );
});
