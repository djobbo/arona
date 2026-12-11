import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { mountMessageScoped as mountDiscord } from "@arona/platform-discord";
import { FakeChannel } from "@arona/platform-discord/testing";
import { mountMessageScoped as mountSlack, SlackWebClient } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import * as Settings from "./settings";
import { SettingsComponent as DiscordSettings } from "../discord/settings";
import { SettingsComponent as SlackSettings } from "../slack/settings";
import { clickDiscord, clickSlack, texts } from "../testing";

const props: Settings.Props = {
  title: "Appearance",
  fields: [
    {
      id: "theme",
      label: "Theme",
      kind: "select",
      options: [
        { id: "light", label: "Light" },
        { id: "dark", label: "Dark" },
      ],
      defaultValue: "dark",
    },
    {
      id: "size",
      label: "Text size",
      kind: "radio",
      options: [
        { id: "s", label: "Small" },
        { id: "l", label: "Large" },
      ],
    },
    { id: "notify", label: "Notifications", kind: "checkbox" },
  ],
};

describe("Settings spec", () => {
  it("starts from field defaults", () => {
    const model = Settings.init(props);
    expect(Settings.selectionOf(model, "theme")).toBe("dark");
    expect(Settings.selectionOf(model, "size")).toBe("s");
    expect(Settings.checkedOf(model, "notify")).toBe(false);
    expect(model.dirty).toBe(false);
    expect(Settings.canSave(model)).toBe(false);
  });

  it("accepts a declared select value and ignores others", () => {
    const model = Settings.init(props);
    const selected = Settings.transition(
      model,
      Settings.Message.Selected({ fieldId: "theme", value: "light" }),
      props,
    );
    expect(Settings.selectionOf(selected.model, "theme")).toBe("light");
    expect(selected.model.dirty).toBe(true);
    expect(Settings.canSave(selected.model)).toBe(true);

    const invalid = Settings.transition(
      model,
      Settings.Message.Selected({ fieldId: "theme", value: "sepia" }),
      props,
    );
    expect(invalid.model).toBe(model);
  });

  it("toggles checkboxes only", () => {
    const model = Settings.init(props);
    const toggled = Settings.transition(
      model,
      Settings.Message.Toggled({ fieldId: "notify", checked: true }),
      props,
    );
    expect(Settings.checkedOf(toggled.model, "notify")).toBe(true);
    expect(
      Settings.transition(
        model,
        Settings.Message.Toggled({ fieldId: "theme", checked: true }),
        props,
      ).model,
    ).toBe(model);
  });

  it("saves, resets and cancels", () => {
    const edited = Settings.transition(
      Settings.init(props),
      Settings.Message.Selected({ fieldId: "theme", value: "light" }),
      props,
    ).model;
    const saved = Settings.transition(edited, Settings.Message.ClickedSave(), props);
    expect(saved.model.status).toBe("saved");
    expect(saved.events).toEqual([
      Settings.Event.Saved({ selections: saved.model.selections, toggles: saved.model.toggles }),
    ]);

    const reset = Settings.transition(saved.model, Settings.Message.ClickedReset(), props);
    expect(Settings.selectionOf(reset.model, "theme")).toBe("dark");
    expect(reset.model.dirty).toBe(false);

    const cancelled = Settings.transition(edited, Settings.Message.ClickedCancel(), props);
    expect(cancelled.model.status).toBe("cancelled");
    expect(cancelled.events).toEqual([Settings.Event.Cancelled()]);
    expect(
      Settings.transition(
        cancelled.model,
        Settings.Message.Selected({ fieldId: "theme", value: "light" }),
        props,
      ).model,
    ).toBe(cancelled.model);
  });
});

describe("Settings on a fake Discord channel", () => {
  it.effect("changes a radio field, toggles a checkbox and saves", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordSettings, props);
      expect(texts(root.host)).toContain("Appearance");
      expect(yield* clickDiscord(root.host, "Large")).toBe(true);
      expect(yield* clickDiscord(root.host, "Notifications: Off")).toBe(true);
      expect(texts(root.host)).toContain("Notifications: On");
      expect(yield* clickDiscord(root.host, "Save settings")).toBe(true);
      expect(texts(root.host)).toContain("Settings saved.");
    }),
  );

  it.effect("renders a select menu for a select field", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordSettings, props);
      const select = root.host.nodes().find((node) => node.tag === "select");
      expect(select?.attrs["placeholder"]).toBe("Theme");
    }),
  );
});

describe("Settings on a fake Slack channel", () => {
  it.effect("changes a select field with a button and saves", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      const { root } = yield* mountSlack(messageRef(), SlackSettings, props).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      expect(yield* clickSlack(root.host, "Light")).toBe(true);
      expect(yield* clickSlack(root.host, "Save settings")).toBe(true);
      expect(texts(root.host)).toContain("Settings saved.");
    }),
  );
});
