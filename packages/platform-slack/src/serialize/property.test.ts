import { BotNode } from "@arona/core";
import type { KnownBlock, ModalView } from "@slack/types";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { serializeBlocks, serializeModalView } from "./index";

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

describe("slack block invariants", () => {
  it("only emits structurally valid blocks", () => {
    fc.assert(
      fc.property(fc.array(specArb, { maxLength: 5 }), (specs) => {
        let blocks: ReadonlyArray<KnownBlock>;
        try {
          blocks = serializeBlocks(build(specs));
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
              if (block.accessory.type === "button") {
                expect(block.accessory.action_id).toBeTruthy();
                expect(block.accessory.text.text.length).toBeGreaterThan(0);
              }
            }
          }
          if (block.type === "actions") {
            expect(block.elements?.length ?? 0).toBeGreaterThanOrEqual(1);
            expect(block.elements?.length ?? 0).toBeLessThanOrEqual(25);
            for (const element of block.elements ?? []) {
              expect(element.type).toBe("button");
              if (element.type === "button") {
                expect(element.action_id).toBeTruthy();
                expect(element.text.text.length).toBeGreaterThan(0);
              }
            }
          }
        }
      }),
      { numRuns: 300, endOnFailure: true },
    );
  });
});

type ParityKind =
  | "header"
  | "context"
  | "image"
  | "select"
  | "multiSelect"
  | "externalSelect"
  | "overflow"
  | "radioGroup"
  | "checkboxGroup"
  | "datepicker"
  | "timepicker"
  | "misplacedSelect"
  | "misplacedTextInput"
  | "modal";

interface ParitySpec {
  readonly kind: ParityKind;
  readonly optionCount: number;
  readonly textLength: number;
  readonly validUrl: boolean;
  readonly inputCount: number;
}

const parityArb: fc.Arbitrary<ParitySpec> = fc.record({
  kind: fc.constantFrom<ParityKind>(
    "header",
    "context",
    "image",
    "select",
    "multiSelect",
    "externalSelect",
    "overflow",
    "radioGroup",
    "checkboxGroup",
    "datepicker",
    "timepicker",
    "misplacedSelect",
    "misplacedTextInput",
    "modal",
  ),
  optionCount: fc.integer({ min: 0, max: 8 }),
  textLength: fc.integer({ min: 0, max: 160 }),
  validUrl: fc.boolean(),
  inputCount: fc.integer({ min: 0, max: 2 }),
});

const option = (index: number): BotNode => {
  const node = create("option");
  node.props["value"] = `value-${index}`;
  text(node, `Option ${index}`);
  return node;
};

const content = (tag: "text" | "markdown", value: string): BotNode => {
  const node = create(tag);
  text(node, value);
  return node;
};

const elementFor = (spec: ParitySpec): BotNode => {
  const node = create(spec.kind === "misplacedSelect" ? "select" : spec.kind);
  node.props["actionId"] = id("action");
  if (spec.kind === "datepicker") node.props["initialDate"] = "2026-12-06";
  if (spec.kind === "timepicker") node.props["initialTime"] = "14:30";
  if (
    spec.kind === "select" ||
    spec.kind === "multiSelect" ||
    spec.kind === "overflow" ||
    spec.kind === "radioGroup" ||
    spec.kind === "checkboxGroup"
  ) {
    for (let index = 0; index < spec.optionCount; index++) node.append(option(index));
  }
  return node;
};

const parityBlock = (spec: ParitySpec): BotNode => {
  if (spec.kind === "header") {
    const block = create("header");
    text(block, "h".repeat(spec.textLength));
    return block;
  }
  if (spec.kind === "context") {
    const block = create("context");
    for (let index = 0; index < spec.optionCount; index++) {
      block.append(content("markdown", `*item ${index}*`));
    }
    if (spec.validUrl) {
      const image = create("image");
      image.props["url"] = "https://example.com/icon.png";
      image.props["altText"] = "icon";
      block.append(image);
    }
    return block;
  }
  if (spec.kind === "image") {
    const block = create("image");
    if (spec.validUrl) {
      block.props["url"] = "https://example.com/chart.png";
      block.props["altText"] = "chart";
    }
    return block;
  }
  if (spec.kind === "misplacedSelect" || spec.kind === "misplacedTextInput") {
    return spec.kind === "misplacedSelect" ? elementFor(spec) : create("textInput");
  }
  const actions = create("actions");
  actions.append(spec.kind === "modal" ? create("datepicker") : elementFor(spec));
  return actions;
};

const parityRoot = (specs: ReadonlyArray<ParitySpec>): BotNode => {
  counter = 0;
  const root = create("#root");
  const blocks = create("blocks");
  for (const spec of specs) {
    if (spec.kind === "modal") continue;
    blocks.append(parityBlock(spec));
  }
  root.append(blocks);
  return root;
};

const maxOptions: Readonly<Record<string, number>> = {
  select: 100,
  multiSelect: 100,
  overflow: 5,
  radioGroup: 10,
  checkboxGroup: 10,
};

describe("slack parity invariants", () => {
  it("only emits valid parity blocks or fails with a specific reason", () => {
    fc.assert(
      fc.property(fc.array(parityArb, { maxLength: 4 }), (specs) => {
        let blocks: ReadonlyArray<KnownBlock>;
        try {
          blocks = serializeBlocks(parityRoot(specs));
        } catch (cause) {
          expect(cause).toBeInstanceOf(Error);
          return;
        }
        for (const block of blocks) {
          expect(block.block_id).toBeTruthy();
          if (block.type === "header") {
            expect(block.text.text.length).toBeLessThanOrEqual(150);
          }
          if (block.type === "context") {
            expect(block.elements.length).toBeGreaterThanOrEqual(1);
            expect(block.elements.length).toBeLessThanOrEqual(10);
            for (const element of block.elements) {
              expect(["plain_text", "mrkdwn", "image"]).toContain(element.type);
            }
          }
          if (block.type === "image") {
            expect("image_url" in block && block.image_url).toBeTruthy();
            expect(block.alt_text).toBeTruthy();
          }
          if (block.type === "actions") {
            expect(block.elements.length).toBeGreaterThanOrEqual(1);
            expect(block.elements.length).toBeLessThanOrEqual(25);
            for (const element of block.elements) {
              expect(element.action_id ?? "").not.toBe("");
              if (
                element.type === "static_select" ||
                element.type === "multi_static_select" ||
                element.type === "overflow" ||
                element.type === "radio_buttons" ||
                element.type === "checkboxes"
              ) {
                const options = element.options ?? [];
                expect(options.length).toBeGreaterThanOrEqual(1);
                expect(options.length).toBeLessThanOrEqual(maxOptions[element.type] ?? 100);
              }
              if (element.type === "datepicker") {
                expect(element.initial_date).toBe("2026-12-06");
              }
              if (element.type === "timepicker") {
                expect(element.initial_time).toBe("14:30");
              }
            }
          }
        }
      }),
      { numRuns: 200, endOnFailure: true },
    );
  });

  it("only emits valid modal views", () => {
    fc.assert(
      fc.property(parityArb, (spec) => {
        counter = 0;
        const modal = create("modal");
        modal.props["title"] = "x".repeat(Math.max(1, Math.min(24, spec.textLength)) || 1);
        const input = create("input");
        input.props["label"] = "Field";
        for (let index = 0; index < spec.inputCount; index++) {
          const field = create("textInput");
          field.props["actionId"] = `field-${index}`;
          input.append(field);
        }
        modal.append(input);

        let view: ModalView;
        try {
          view = serializeModalView(modal);
        } catch (cause) {
          expect(cause).toBeInstanceOf(Error);
          return;
        }
        expect(view.title.text.length).toBeLessThanOrEqual(24);
        expect(view.blocks.length).toBeGreaterThanOrEqual(1);
        expect(view.callback_id).toBeTruthy();
        for (const block of view.blocks) {
          expect(block.type).toBe("input");
          if ("element" in block) {
            expect(block.element.action_id).toBeTruthy();
            expect(block.label.text.length).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 100, endOnFailure: true },
    );
  });
});
