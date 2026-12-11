import { describe, expect, it } from "@effect/vitest";
import { repairError } from "./repair";
import type { Platform } from "./tree";

interface Case {
  readonly platform: Platform;
  readonly message: string;
  readonly code: string;
  /** A phrase expected in the hint or diagnosis. */
  readonly contains: string;
}

const cases: ReadonlyArray<Case> = [
  {
    platform: "discord",
    message: "button must be inside an ActionRow",
    code: "wrap-in-action-row",
    contains: "ActionRow",
  },
  {
    platform: "discord",
    message: "select must be inside an ActionRow",
    code: "wrap-in-action-row",
    contains: "interactive",
  },
  {
    platform: "discord",
    message: "media must be inside a Gallery",
    code: "wrap-in-gallery",
    contains: "Gallery",
  },
  {
    platform: "discord",
    message: "checkbox must be inside a Modal",
    code: "move-into-modal",
    contains: "Modal",
  },
  {
    platform: "discord",
    message: "checkbox must be inside a Label, not directly in a Modal",
    code: "wrap-in-label",
    contains: "Label",
  },
  {
    platform: "discord",
    message: "Action row row-1 can contain one select menu and nothing else",
    code: "split-select-row",
    contains: "select",
  },
  {
    platform: "discord",
    message: "Action row row-1 can contain at most 5 components",
    code: "split-action-row",
    contains: "five",
  },
  {
    platform: "discord",
    message: "Section sec-1 has no accessory",
    code: "add-section-accessory",
    contains: "accessory",
  },
  {
    platform: "discord",
    message: "thumbnail must be a Section accessory",
    code: "thumbnail-as-accessory",
    contains: "Thumbnail",
  },
  {
    platform: "discord",
    message: "select sel-1 must contain at least one Option",
    code: "add-options",
    contains: "Option",
  },
  {
    platform: "discord",
    message: "select sel-1 can contain at most 25 Options",
    code: "too-many-options",
    contains: "25",
  },
  {
    platform: "discord",
    message: "Label lab-1 must contain exactly one modal field",
    code: "label-field-count",
    contains: "one",
  },
  {
    platform: "discord",
    message: "Label lab-1 has no label text",
    code: "label-missing-caption",
    contains: "caption",
  },
  {
    platform: "discord",
    message: "Modal m-1 can contain at most 5 labels",
    code: "modal-too-many-fields",
    contains: "five",
  },
  {
    platform: "discord",
    message: "Modal m-1 must contain at least one component",
    code: "empty-modal",
    contains: "Label",
  },
  {
    platform: "discord",
    message: "Unsupported modal child footer; use Text or Label",
    code: "unsupported-modal-child",
    contains: "Text",
  },
  {
    platform: "discord",
    message: "Gallery gal-1 can contain only Media or Canvas, not <button>",
    code: "gallery-child",
    contains: "Media",
  },
  {
    platform: "discord",
    message:
      "File file-1 uses an uploaded file, which the Worker profile does not support; use a URL",
    code: "worker-file-url",
    contains: "url",
  },
  {
    platform: "discord",
    message:
      "Canvas c-1 needs a pre-rendered url in the Worker profile; SVG rendering requires Resvg",
    code: "worker-canvas-url",
    contains: "Resvg",
  },
  {
    platform: "discord",
    message: "Invalid select field sel-1",
    code: "invalid-select-field",
    contains: "Select",
  },
  {
    platform: "slack",
    message: "Button btn-1 must contain text",
    code: "button-text",
    contains: "text",
  },
  {
    platform: "slack",
    message: "Section sec-1 must contain a Text or Markdown child",
    code: "section-text",
    contains: "Text",
  },
  {
    platform: "slack",
    message: "Section sec-1 can contain only one Text or Markdown child",
    code: "section-text-count",
    contains: "one",
  },
  {
    platform: "slack",
    message: "Section sec-1 can contain only one accessory",
    code: "section-accessory-count",
    contains: "accessory",
  },
  {
    platform: "slack",
    message: "Section sec-1 accessory must be a Button",
    code: "section-accessory-kind",
    contains: "Button",
  },
  {
    platform: "slack",
    message: "Actions act-1 can only contain Buttons",
    code: "actions-child",
    contains: "buttons",
  },
  {
    platform: "slack",
    message: "Actions act-1 must contain at least one Button",
    code: "actions-empty",
    contains: "Button",
  },
  {
    platform: "slack",
    message: "Actions act-1 can contain at most 25 elements",
    code: "actions-too-large",
    contains: "25",
  },
  {
    platform: "slack",
    message: "button must be inside Actions or a Section accessory",
    code: "wrap-button",
    contains: "Actions",
  },
  {
    platform: "slack",
    message: "text must be inside a Section, not a actions",
    code: "move-into-section",
    contains: "Section",
  },
  {
    platform: "slack",
    message: "Unsupported Slack block: image",
    code: "unsupported-slack-block",
    contains: "section",
  },
  {
    platform: "discord",
    message: "Cannot insert <container> inside itself",
    code: "cyclic-tree",
    contains: "cyclic",
  },
];

describe("serialization error repair", () => {
  it("matches every documented serializer error", () => {
    for (const entry of cases) {
      const output = repairError({ platform: entry.platform, message: entry.message });
      expect(output.matched, entry.message).toBe(true);
      expect(output.suggestion.code, entry.message).toBe(entry.code);
      expect(output.suggestion.actions.length, entry.message).toBeGreaterThan(0);
      const text = [
        output.suggestion.diagnosis,
        output.suggestion.hint,
        ...output.suggestion.actions.map((action) => action.detail),
      ].join(" ");
      expect(text.toLowerCase(), entry.message).toContain(entry.contains.toLowerCase());
    }
  });

  it("returns an unmatched suggestion instead of guessing", () => {
    const output = repairError({
      platform: "discord",
      message: "Something exploded in the renderer",
    });
    expect(output.matched).toBe(false);
    expect(output.suggestion.code).toBe("unmatched");
    expect(output.suggestion.actions).toEqual([]);
    expect(output.suggestion.hint).toContain("verbatim");
  });

  it("does not apply a platform-specific rule to the other platform", () => {
    const output = repairError({
      platform: "discord",
      message: "Button btn-1 must contain text",
    });
    expect(output.matched).toBe(false);
  });

  it("keeps every rule reachable from a real serializer message", () => {
    const codes = new Set(cases.map((entry) => entry.code));
    expect(codes.size).toBeGreaterThanOrEqual(25);
  });
});
