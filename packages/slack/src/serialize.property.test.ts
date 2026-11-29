import { BotNode } from "@arona/core";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { serializeBlocks } from "./serialize";

/**
 * Slack composition rules are enforced by throwing. This property generates
 * arbitrary trees, then checks that every tree the serializer accepts produces
 * Block Kit that satisfies the platform's structural rules.
 */

type Kind = "section" | "actions" | "divider" | "text" | "markdown" | "button" | "blocks";

interface Spec {
  readonly kind: Kind;
  readonly texts: ReadonlyArray<"text" | "markdown">;
  readonly accessories: ReadonlyArray<{ readonly text: boolean }>;
  readonly buttons: ReadonlyArray<{ readonly text: boolean }>;
  readonly children: ReadonlyArray<Spec>;
}

const specArb: fc.Arbitrary<Spec> = fc.letrec((tie) => ({
  spec: fc.oneof(
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant("section" as const),
        texts: fc.array(fc.constantFrom<"text" | "markdown">("text", "markdown"), { maxLength: 2 }),
        accessories: fc.array(fc.record({ text: fc.boolean() }), { maxLength: 2 }),
        buttons: fc.constant([]),
        children: fc.constant([]),
      }),
    },
    {
      weight: 3,
      arbitrary: fc.record({
        kind: fc.constant("actions" as const),
        texts: fc.constant([]),
        accessories: fc.constant([]),
        buttons: fc.array(fc.record({ text: fc.boolean() }), { maxLength: 30 }),
        children: fc.constant([]),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant("divider" as const),
        texts: fc.constant([]),
        accessories: fc.constant([]),
        buttons: fc.constant([]),
        children: fc.constant([]),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constantFrom<Kind>("text", "markdown", "button"),
        texts: fc.constant([]),
        accessories: fc.constant([]),
        buttons: fc.constant([]),
        children: fc.constant([]),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant("blocks" as const),
        texts: fc.constant([]),
        accessories: fc.constant([]),
        buttons: fc.constant([]),
        children: fc.array(tie("spec") as fc.Arbitrary<Spec>, { maxLength: 3 }),
      }),
    },
  ) as fc.Arbitrary<Spec>,
})).spec;

let counter = 0;
const id = (tag: string): string => `${tag}-${++counter}`;

const create = (tag: string): BotNode => new BotNode(tag, id(tag));

const text = (parent: BotNode, value: string): void => {
  const node = new BotNode("#text", id("text"), true);
  node.text = value;
  parent.append(node);
};

const build = (specs: ReadonlyArray<Spec>): BotNode => {
  counter = 0;
  const root = new BotNode("#root", id("root"));
  const add = (parent: BotNode, spec: Spec): void => {
    switch (spec.kind) {
      case "section": {
        const node = create("section");
        for (const kind of spec.texts) {
          const child = create(kind);
          text(child, "hello");
          node.append(child);
        }
        for (const accessory of spec.accessories) {
          const button = create("button");
          if (accessory.text) text(button, "B");
          button.attrs["role"] = "accessory";
          node.append(button);
        }
        parent.append(node);
        break;
      }
      case "actions": {
        const node = create("actions");
        for (const button of spec.buttons) {
          const child = create("button");
          child.props["actionId"] = id("action");
          if (button.text) text(child, "B");
          node.append(child);
        }
        parent.append(node);
        break;
      }
      case "divider":
        parent.append(create("divider"));
        break;
      case "text":
      case "markdown":
      case "button": {
        const node = create(spec.kind);
        if (spec.kind !== "button") text(node, "hello");
        parent.append(node);
        break;
      }
      case "blocks": {
        const node = create("blocks");
        for (const child of spec.children) add(node, child);
        parent.append(node);
        break;
      }
    }
  };
  for (const spec of specs) add(root, spec);
  return root;
};

type Block = {
  readonly type: string;
  readonly block_id?: string;
  readonly text?: { readonly type: string; readonly text: string };
  readonly accessory?: {
    readonly type: string;
    readonly action_id?: string;
    readonly text?: { readonly text: string };
  };
  readonly elements?: ReadonlyArray<{
    readonly type: string;
    readonly action_id?: string;
    readonly text?: { readonly text: string };
  }>;
};

describe("slack block invariants", () => {
  it("only emits structurally valid blocks", () => {
    fc.assert(
      fc.property(fc.array(specArb, { maxLength: 5 }), (specs) => {
        let blocks: ReadonlyArray<Block>;
        try {
          blocks = serializeBlocks(build(specs)) as unknown as ReadonlyArray<Block>;
        } catch {
          return;
        }
        for (const block of blocks) {
          expect(["section", "actions", "divider"]).toContain(block.type);
          expect(block.block_id).toBeTruthy();
          if (block.type === "section") {
            expect(block.text).toBeDefined();
            expect(["plain_text", "mrkdwn"]).toContain(block.text?.type);
            expect(block.text?.text.length).toBeGreaterThan(0);
            if (block.accessory !== undefined) {
              expect(block.accessory.type).toBe("button");
              expect(block.accessory.action_id).toBeTruthy();
              expect(block.accessory.text?.text.length).toBeGreaterThan(0);
            }
          }
          if (block.type === "actions") {
            expect(block.elements?.length ?? 0).toBeGreaterThanOrEqual(1);
            expect(block.elements?.length ?? 0).toBeLessThanOrEqual(25);
            for (const element of block.elements ?? []) {
              expect(element.type).toBe("button");
              expect(element.action_id).toBeTruthy();
              expect(element.text?.text.length).toBeGreaterThan(0);
            }
          }
        }
      }),
      { numRuns: 300, endOnFailure: true },
    );
  });
});
