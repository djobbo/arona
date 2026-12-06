import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  assertRenderBudget,
  discordBudget,
  measureDiscord,
  RenderBudgetError,
  slackBudget,
  validateDiscordBudget,
  validateSlackBudget,
} from "./budget";

const slackSection = (index: number) => ({
  type: "section",
  block_id: `s-${index}`,
  text: { type: "mrkdwn", text: `section ${index}` },
});

const slackActions = (elements: number) => ({
  type: "actions",
  block_id: "actions",
  elements: Array.from({ length: elements }, (_, index) => ({
    type: "button",
    action_id: `button-${index}`,
    text: { type: "plain_text", text: `button ${index}` },
  })),
});

const discordText = (content: string) => ({ type: 10, content });

const discordRow = (components: number) => ({
  type: 1,
  components: Array.from({ length: components }, (_, index) => ({
    type: 2,
    style: 2,
    custom_id: `button-${index}`,
    label: "button",
  })),
});

describe("validateSlackBudget", () => {
  it("accepts a message exactly at the block limit", () => {
    const blocks = Array.from({ length: slackBudget.maxBlocks }, (_, index) => slackSection(index));
    expect(validateSlackBudget(blocks)).toEqual([]);
  });

  it("reports a message one block over the limit", () => {
    const blocks = Array.from({ length: slackBudget.maxBlocks + 1 }, (_, index) =>
      slackSection(index),
    );
    const violations = validateSlackBudget(blocks);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      code: "too-many-blocks",
      limit: slackBudget.maxBlocks,
      actual: slackBudget.maxBlocks + 1,
    });
  });

  it("reports every Actions block over the element limit", () => {
    const blocks = [
      slackActions(slackBudget.maxActionsElements),
      slackActions(slackBudget.maxActionsElements + 1),
      slackActions(slackBudget.maxActionsElements + 2),
    ];
    const violations = validateSlackBudget(blocks);
    expect(violations.map((item) => item.code)).toEqual([
      "too-many-actions-elements",
      "too-many-actions-elements",
    ]);
    expect(violations.map((item) => item.actual)).toEqual([
      slackBudget.maxActionsElements + 1,
      slackBudget.maxActionsElements + 2,
    ]);
  });

  it("never reports a violation for an arbitrary short message", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 20 }), { maxLength: 6 }), (counts) => {
        const blocks = counts.map((count) => slackActions(count));
        expect(validateSlackBudget(blocks)).toEqual([]);
      }),
    );
  });
});

describe("validateDiscordBudget", () => {
  it("accepts a payload exactly at the component and row limits", () => {
    const rows = Array.from({ length: discordBudget.maxActionRows }, () =>
      discordRow(discordBudget.maxComponentsPerRow),
    );
    expect(validateDiscordBudget(rows)).toEqual([]);
  });

  it("measures nested components and text across the whole payload", () => {
    const payload = {
      components: [{ type: 17, components: [discordText("hello"), discordRow(2)] }, discordRow(3)],
    };
    expect(measureDiscord(payload)).toMatchObject({
      total: 9,
      actionRows: 2,
      characters: 5,
      largestRow: 3,
    });
    expect(validateDiscordBudget(payload)).toEqual([]);
  });

  it("reports too many components, rows, and row members", () => {
    const rows = Array.from({ length: discordBudget.maxActionRows + 1 }, () =>
      discordRow(discordBudget.maxComponentsPerRow + 1),
    );
    const violations = validateDiscordBudget(rows);
    expect(violations.map((item) => item.code)).toEqual([
      "too-many-components",
      "too-many-action-rows",
      "too-many-row-components",
    ]);
  });

  it("reports too many select options and too much text", () => {
    const payload = [
      {
        type: 3,
        custom_id: "select",
        options: Array.from({ length: discordBudget.maxSelectOptions + 1 }, (_, index) => ({
          label: `option ${index}`,
          value: String(index),
        })),
      },
      discordText("x".repeat(discordBudget.maxCharacters + 1)),
    ];
    const codes = validateDiscordBudget(payload).map((item) => item.code);
    expect(codes).toContain("too-many-select-options");
    expect(codes).toContain("too-much-text");
  });

  it("never reports a violation for components under every limit", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: discordBudget.maxActionRows }),
        fc.integer({ min: 1, max: discordBudget.maxComponentsPerRow }),
        (rows, components) => {
          const payload = Array.from({ length: rows }, () => discordRow(components));
          expect(validateDiscordBudget(payload)).toEqual([]);
        },
      ),
    );
  });
});

describe("RenderBudgetError", () => {
  it("is thrown with the platform, violations, and a repair hint", () => {
    const payload = Array.from({ length: slackBudget.maxBlocks + 1 }, (_, index) =>
      slackSection(index),
    );
    let caught: unknown;
    try {
      assertRenderBudget("slack", payload);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RenderBudgetError);
    if (caught instanceof RenderBudgetError) {
      expect(caught.violations[0]?.code).toBe("too-many-blocks");
      expect(caught.code).toBe("arona/render-budget");
    }
  });

  it("returns the payload unchanged when it is inside the budget", () => {
    const payload = [slackSection(0)];
    expect(assertRenderBudget("slack", payload)).toBe(payload);
  });
});
