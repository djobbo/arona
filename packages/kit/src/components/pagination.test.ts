import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Pagination from "./pagination";
import { PaginationComponent as DiscordPagination } from "../discord/pagination";
import { PaginationComponent as SlackPagination } from "../slack/pagination";
import { clickDiscord, clickSlack, texts } from "../testing";

const initial = Pagination.init({ totalPages: 5, initialPage: 2 });

describe("Pagination spec", () => {
  it("clamps the first page into range", () => {
    expect(Pagination.init({ totalPages: 5, initialPage: 0 })).toEqual({
      page: 1,
      totalPages: 5,
    });
    expect(Pagination.init({ totalPages: 5, initialPage: 99 })).toEqual({
      page: 5,
      totalPages: 5,
    });
    expect(Pagination.init({ totalPages: 0 })).toEqual({ page: 0, totalPages: 0 });
  });

  it("moves by one and saturates at the ends", () => {
    expect(Pagination.transition(initial, Pagination.Message.ClickedNext()).page).toBe(3);
    expect(Pagination.transition(initial, Pagination.Message.ClickedFirst()).page).toBe(1);
    expect(Pagination.transition(initial, Pagination.Message.ClickedLast()).page).toBe(5);
    expect(
      Pagination.transition({ page: 1, totalPages: 5 }, Pagination.Message.ClickedPrev()).page,
    ).toBe(1);
    expect(
      Pagination.transition({ page: 5, totalPages: 5 }, Pagination.Message.ClickedNext()).page,
    ).toBe(5);
  });

  it("labels the indicator and controls", () => {
    expect(Pagination.indicator(initial)).toBe("Page 2 of 5");
    expect(Pagination.indicator(initial, "Results")).toBe("Results 2 of 5");
    expect(Pagination.indicator({ page: 0, totalPages: 0 })).toBe("No pages");
    expect(Pagination.controlLabels()).toEqual({
      first: "First page",
      previous: "Previous page",
      next: "Next page",
      last: "Last page",
    });
  });
});

describe("Pagination on a fake Discord channel", () => {
  it.effect("renders an indicator and moves to the next page on click", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordPagination, {
        totalPages: 5,
        initialPage: 2,
      });
      const before = texts(root.host);
      const clicked = yield* clickDiscord(root.host, "Next page");
      const after = texts(root.host);
      expect(before).toContain("Page 2 of 5");
      expect(clicked).toBe(true);
      expect(after).toContain("Page 3 of 5");
    }),
  );
});

describe("Pagination on a fake Slack channel", () => {
  it.effect("renders the indicator and moves to the last page on click", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackPagination, {
        totalPages: 5,
        initialPage: 2,
      }).pipe(Effect.provideService(SlackWebClient, client));
      const clicked = yield* clickSlack(root.host, "Last page");
      const after = texts(root.host);
      expect(clicked).toBe(true);
      expect(after).toContain("Page 5 of 5");
    }),
  );
});
