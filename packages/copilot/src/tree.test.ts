import { describe, expect, it } from "@effect/vitest";
import fc from "fast-check";
import { Option, Schema } from "effect";
import { type TreeNode, ValidateTreeInput, validateTree } from "./tree";

const container: TreeNode = {
  tag: "container",
  children: [
    { tag: "text", text: "Release notes" },
    {
      tag: "actionRow",
      children: [
        { tag: "button", text: "Deploy", attrs: { customId: "deploy" } },
        { tag: "button", text: "Cancel", attrs: { customId: "cancel" } },
      ],
    },
  ],
};

describe("component tree validation", () => {
  it("accepts a rendered Discord message", () => {
    const result = validateTree("discord", [container]);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.nodeCount).toBe(5);
  });

  it("reports an interactive component at the top level with a path", () => {
    const result = validateTree("discord", [{ tag: "button", text: "Run" }]);
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe("bad-parent");
    expect(result.errors[0]?.path).toBe("nodes[0]");
    expect(result.errors[0]?.hint).toContain("actionRow");
  });

  it("requires a section accessory", () => {
    const result = validateTree("discord", [
      { tag: "section", children: [{ tag: "text", text: "Hello" }] },
    ]);
    expect(result.errors.map((issue) => issue.code)).toContain("bad-accessory");
  });

  it("accepts a section with a button accessory", () => {
    const result = validateTree("discord", [
      {
        tag: "section",
        children: [
          { tag: "text", text: "Hello" },
          { tag: "button", text: "Open", attrs: { role: "accessory", customId: "open" } },
        ],
      },
    ]);
    expect(result.valid).toBe(true);
  });

  it("rejects a sixth action-row child", () => {
    const buttons = Array.from({ length: 6 }, (_value, index) => ({
      tag: "button",
      text: `B${index}`,
      attrs: { customId: `b${index}` },
    }));
    const result = validateTree("discord", [{ tag: "actionRow", children: buttons }]);
    expect(result.errors.map((issue) => issue.code)).toContain("too-many-children");
    expect(result.errors[0]?.message).toContain("6");
  });

  it("rejects a modal field outside a label", () => {
    const result = validateTree("discord", [
      {
        tag: "modal",
        attrs: { customId: "feedback", title: "Feedback" },
        children: [{ tag: "textInput", attrs: { customId: "summary" } }],
      },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors.some((issue) => issue.path === "nodes[0].children[0]")).toBe(true);
  });

  it("warns, but does not fail, on duplicate custom ids", () => {
    const result = validateTree("discord", [
      {
        tag: "actionRow",
        children: [
          { tag: "button", text: "A", attrs: { customId: "same" } },
          { tag: "button", text: "B", attrs: { customId: "same" } },
        ],
      },
    ]);
    expect(result.valid).toBe(true);
    expect(result.warnings[0]?.code).toBe("duplicate-id");
    expect(result.warnings[0]?.path).toBe("nodes[0].children[1]");
  });

  it("rejects an unknown tag with the vocabulary in the hint", () => {
    const result = validateTree("discord", [{ tag: "embed" }]);
    expect(result.errors[0]?.code).toBe("unknown-tag");
    expect(result.errors[0]?.hint).toContain("actionRow");
  });

  it("accepts a Slack section and rejects one without text", () => {
    const valid = validateTree("slack", [
      {
        tag: "section",
        children: [{ tag: "markdown", text: "hello" }],
      },
    ]);
    expect(valid.valid).toBe(true);
    const invalid = validateTree("slack", [{ tag: "section" }]);
    expect(invalid.valid).toBe(false);
    expect(invalid.errors[0]?.code).toBe("missing-child");
  });

  it("rejects a Discord tag in a Slack tree", () => {
    const result = validateTree("slack", [{ tag: "actionRow", children: [] }]);
    expect(result.errors[0]?.code).toBe("unknown-tag");
  });

  it("warns on an empty tree", () => {
    const result = validateTree("discord", []);
    expect(result.valid).toBe(true);
    expect(result.warnings[0]?.code).toBe("empty-root");
    expect(result.nodeCount).toBe(0);
  });

  it("stops at the depth cap instead of overflowing the stack", () => {
    let node: TreeNode = { tag: "text", text: "leaf" };
    for (let index = 0; index < 40; index += 1) {
      node = { tag: "fragment", children: [node] };
    }
    const result = validateTree("discord", [node]);
    expect(result.valid).toBe(false);
    expect(result.errors.map((issue) => issue.code)).toContain("too-deep");
    expect(result.nodeCount).toBeLessThanOrEqual(5_000);
  });

  it("stops at the node cap instead of walking forever", () => {
    const nodes: ReadonlyArray<TreeNode> = Array.from({ length: 5_100 }, () => ({
      tag: "text",
      text: "x",
    }));
    const result = validateTree("discord", nodes);
    expect(result.errors.map((issue) => issue.code)).toContain("too-large");
    expect(result.nodeCount).toBe(5_001);
  });

  it("validates arbitrary JSON without throwing", () => {
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 5 }), (value) => {
        const decoded = Schema.decodeUnknownOption(ValidateTreeInput)(value);
        Option.match(decoded, {
          onNone: () => undefined,
          onSome: (input) => {
            const result = validateTree(input.platform, input.nodes);
            expect(result.nodeCount).toBeLessThanOrEqual(5_000);
            expect(result.valid).toBe(result.errors.length === 0);
            for (const issue of [...result.errors, ...result.warnings]) {
              expect(issue.path.length).toBeGreaterThan(0);
              expect(issue.hint.length).toBeGreaterThan(0);
            }
          },
        });
      }),
      { numRuns: 60 },
    );
  });
});
