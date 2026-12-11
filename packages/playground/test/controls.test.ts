import { describe, expect, it } from "@effect/vitest";
import { controlsFromDiscord, controlsFromSlack } from "../src/controls";

describe("control extraction", () => {
  it("keeps only routed Discord controls and labels their kind", () => {
    const payload = {
      components: [
        {
          type: 17,
          components: [
            { type: 10, content: "Hello" },
            {
              type: 1,
              components: [
                { type: 2, custom_id: "go", label: "Go", style: 1, disabled: false },
                { type: 2, custom_id: "link", url: "https://example.com", label: "Link" },
              ],
            },
            { type: 3, custom_id: "pick", placeholder: "Pick one", options: [] },
          ],
        },
      ],
    };

    const controls = controlsFromDiscord(payload, new Set(["go", "pick"]));
    expect(controls).toEqual([
      { index: 0, id: "go", label: "Go", kind: "button", disabled: false },
      { index: 1, id: "pick", label: "Pick one", kind: "select", disabled: false },
    ]);
  });

  it("follows payload order and preserves disabled Slack buttons", () => {
    const payload = {
      blocks: [
        {
          type: "actions",
          elements: [
            { type: "button", action_id: "first", text: { type: "plain_text", text: "First" } },
            {
              type: "button",
              action_id: "second",
              text: { type: "plain_text", text: "Second" },
              disabled: true,
            },
          ],
        },
      ],
    };

    const controls = controlsFromSlack(payload, new Set(["second"]));
    expect(controls).toEqual([
      { index: 0, id: "second", label: "Second", kind: "button", disabled: true },
    ]);
  });

  it("drops duplicate ids and ids the host does not route", () => {
    const payload = {
      components: [
        { type: 2, custom_id: "same", label: "One" },
        { type: 2, custom_id: "same", label: "Two" },
        { type: 2, custom_id: "other", label: "Other" },
      ],
    };
    expect(controlsFromDiscord(payload, new Set(["same"])).map((control) => control.label)).toEqual(
      ["One"],
    );
  });
});
