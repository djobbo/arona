import { Schema } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { InteractionDescriptor } from "./interaction";
import type { NodeSpec } from "./generators";
import {
  arbitraryInteraction,
  arbitraryJson,
  arbitraryModel,
  arbitraryProps,
  arbitraryText,
  arbitraryTree,
  treeHost,
  treeToBotNode,
} from "./generators";

describe("generators", () => {
  it("generates JSON that the schema accepts", () => {
    fc.assert(
      fc.property(arbitraryJson(3), (value) => {
        expect(Schema.decodeUnknownSync(Schema.Json)(value)).toEqual(value);
      }),
      { numRuns: 100 },
    );
  });

  it("generates props and models as JSON objects", () => {
    fc.assert(
      fc.property(arbitraryProps(), arbitraryModel(), (props, model) => {
        expect(Schema.decodeUnknownSync(Schema.JsonObject)(props)).toEqual(props);
        expect(Schema.decodeUnknownSync(Schema.JsonObject)(model)).toEqual(model);
      }),
      { numRuns: 100 },
    );
  });

  it("generates trees that materialize into BotNodes", () => {
    fc.assert(
      fc.property(arbitraryTree(3), (tree) => {
        expectShape(tree);
        const host = treeHost();
        const node = treeToBotNode(host, tree);
        expect(node.tag).toBe(tree.tag);
        expect(node.textContent()).toBe(expectedText(tree));
      }),
      { numRuns: 100 },
    );
  });

  it("generates platform-neutral interactions", () => {
    fc.assert(
      fc.property(arbitraryInteraction(), (interaction) => {
        expect(Schema.decodeUnknownSync(InteractionDescriptor)(interaction)).toEqual(interaction);
      }),
      { numRuns: 100 },
    );
  });

  it("generates text without NUL characters", () => {
    fc.assert(
      fc.property(arbitraryText(), (text) => {
        expect(text.includes("\u0000")).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

const expectShape = (tree: NodeSpec): void => {
  expect(typeof tree.tag).toBe("string");
  expect(Array.isArray(tree.children)).toBe(true);
  for (const child of tree.children) expectShape(child);
};

const expectedText = (tree: NodeSpec): string => {
  const own = tree.text ?? "";
  return `${own}${tree.children.map(expectedText).join("")}`;
};
