import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Poll from "./poll";
import { PollComponent as DiscordPoll } from "../discord/poll";
import { PollComponent as SlackPoll } from "../slack/poll";
import { clickDiscord, clickSlack, texts } from "../testing";

const props: Poll.Props = {
  question: "Which runtime?",
  options: [
    { id: "node", label: "Node" },
    { id: "bun", label: "Bun" },
  ],
};

describe("Poll spec", () => {
  it("counts one vote and then ignores further votes", () => {
    const start = Poll.init(props);
    const voted = Poll.transition(start, Poll.Message.Voted({ optionId: "node" }));
    expect(voted.model.totalVotes).toBe(1);
    expect(voted.model.results[0]?.votes).toBe(1);
    expect(voted.events).toEqual([Poll.Event.Voted({ optionId: "node" })]);

    const again = Poll.transition(voted.model, Poll.Message.Voted({ optionId: "bun" }));
    expect(again.model).toBe(voted.model);
    expect(again.events).toEqual([]);
  });

  it("ignores unknown options and absorbs votes once closed", () => {
    const start = Poll.init(props);
    expect(Poll.transition(start, Poll.Message.Voted({ optionId: "missing" })).model).toBe(start);
    const closed = Poll.transition(start, Poll.Message.Closed());
    expect(closed.model.closed).toBe(true);
    expect(closed.events).toEqual([Poll.Event.Closed()]);
    expect(Poll.transition(closed.model, Poll.Message.Voted({ optionId: "node" })).model).toBe(
      closed.model,
    );
    expect(Poll.transition(closed.model, Poll.Message.Closed()).events).toEqual([]);
  });

  it("formats results without dividing by zero", () => {
    expect(Poll.percentage(0, 0)).toBe(0);
    expect(Poll.percentage(1, 3)).toBe(33);
    expect(Poll.percentage(2, 3)).toBe(67);
    const [first] = Poll.init(props).results;
    expect(first === undefined ? "" : Poll.resultLabel(first, 0)).toBe("Node — 0 votes (0%)");
  });

  it("starts closed when asked, for a restored message", () => {
    expect(Poll.init({ ...props, closed: true }).closed).toBe(true);
    expect(Poll.canVote(Poll.init({ ...props, closed: true }))).toBe(false);
  });
});

describe("Poll on a fake Discord channel", () => {
  it.effect("records a vote and shows live results", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordPoll, props);
      expect(yield* clickDiscord(root.host, "Vote: Node")).toBe(true);
      const after = texts(root.host);
      expect(after).toContain("Node — 1 vote (100%)");
      expect(after).toContain("Thanks for voting.");
    }),
  );

  it.effect("closes the poll from the close control", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordPoll, props);
      expect(yield* clickDiscord(root.host, "Close poll")).toBe(true);
      expect(texts(root.host)).toContain("Poll closed.");
    }),
  );
});

describe("Poll on a fake Slack channel", () => {
  it.effect("records a vote and shows live results", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackPoll, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(yield* clickSlack(root.host, "Vote: Bun")).toBe(true);
      expect(texts(root.host)).toContain("Bun — 1 vote (100%)");
    }),
  );
});
