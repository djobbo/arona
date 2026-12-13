import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as States from "./states";
import { StatePanelComponent as DiscordStates } from "../discord/states";
import { StatePanelComponent as SlackStates } from "../slack/states";
import { clickDiscord, clickSlack, texts } from "../testing";

describe("State panel spec", () => {
  it("moves between states and retries only where offered", () => {
    const error = States.init({ state: "error", detail: "Network down" });
    const retried = States.transition(error, States.Message.ClickedRetry());
    expect(retried.model.retries).toBe(1);
    expect(retried.events).toEqual([States.Event.Retried({ attempt: 1 })]);

    const loading = States.init({ state: "loading" });
    expect(States.transition(loading, States.Message.ClickedRetry()).model).toBe(loading);
    expect(States.canRetry("loading")).toBe(false);
    expect(States.canRetry("ready")).toBe(false);
  });

  it("adopts a shown state and reports the retry count", () => {
    const model = States.init({ state: "loading", detail: "Fetching" });
    const shown = States.transition(model, States.Message.Shown({ state: "empty" }));
    expect(shown.model.state).toBe("empty");
    expect(States.detail(shown.model, { state: "empty", detail: "Fetching" })).toBe("Fetching");
    const retried = States.transition(shown.model, States.Message.ClickedRetry()).model;
    expect(States.detail(retried, { state: "empty", detail: "Fetching" })).toBe(
      "Fetching Retry 1.",
    );
  });

  it("names each state", () => {
    expect(States.headline("loading")).toBe("Loading…");
    expect(States.headline("empty")).toBe("Nothing here yet");
    expect(States.headline("error")).toBe("Something went wrong");
    expect(States.headline("ready")).toBe("Ready");
  });
});

describe("State panel on a fake Discord channel", () => {
  it.effect("renders an error with a retry action", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordStates, {
        state: "error",
        detail: "Network down",
      });
      expect(texts(root.host)).toContain("Something went wrong");
      expect(yield* clickDiscord(root.host, "Try again")).toBe(true);
      expect(texts(root.host)).toContain("Network down Retry 1.");
    }),
  );
});

describe("State panel on a fake Slack channel", () => {
  it.effect("renders an empty panel", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackStates, {
        state: "empty",
      }).pipe(Effect.provideService(SlackWebClient, client));
      expect(texts(root.host)).toContain("Nothing here yet");
      expect(yield* clickSlack(root.host, "Try again")).toBe(true);
      expect(texts(root.host)).toContain("Retry 1.");
    }),
  );
});
