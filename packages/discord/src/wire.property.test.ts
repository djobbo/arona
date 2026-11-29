import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { DiscordNode } from "./node";
import { buildModal, serializeMessage } from "./serialize";
import { buildJsonModal, serializeJsonMessage } from "./wire-json";

/**
 * The gateway serializer (`discord.js` builders) and the Worker serializer
 * (plain JSON) implement the same Components V2 rules twice. This property
 * checks rule parity: for a random tree, both must accept it or both must
 * reject it, and accepted trees must have the same component shape.
 */

type LeafKind =
  | "text"
  | "button"
  | "buttonNoText"
  | "select"
  | "selectNoOption"
  | "thumbnail"
  | "media"
  | "separator";

type BlockKind = "section" | "row" | "gallery" | "container";

interface LeafSpec {
  readonly kind: LeafKind;
}

interface BlockSpec {
  readonly kind: BlockKind;
  readonly children: ReadonlyArray<LeafKind>;
  readonly textChildren: number;
  readonly accessory: LeafKind | null;
}

const leafArb: fc.Arbitrary<LeafSpec> = fc.record({
  kind: fc.constantFrom<LeafKind>(
    "text",
    "button",
    "buttonNoText",
    "select",
    "selectNoOption",
    "thumbnail",
    "media",
    "separator",
  ),
});

const blockArb: fc.Arbitrary<BlockSpec> = fc.record({
  kind: fc.constantFrom<BlockKind>("section", "row", "gallery", "container"),
  children: fc.array(
    leafArb.map((leaf) => leaf.kind),
    { maxLength: 7 },
  ),
  textChildren: fc.nat({ max: 3 }),
  accessory: fc.option(
    leafArb.map((leaf) => leaf.kind),
    { nil: null },
  ),
});

const treeArb = fc.record({
  blocks: fc.array(blockArb, { maxLength: 4 }),
  leaves: fc.array(
    leafArb.map((leaf) => leaf.kind),
    { maxLength: 6 },
  ),
});

interface Tree {
  readonly blocks: ReadonlyArray<BlockSpec>;
  readonly leaves: ReadonlyArray<LeafKind>;
}

let counter = 0;
const id = (tag: string): string => `${tag}-${++counter}`;

const create = (tag: string): DiscordNode => new DiscordNode(tag, id(tag));

const text = (parent: DiscordNode, value = "hello"): DiscordNode => {
  const node = new DiscordNode("#text", id("text"), true);
  node.text = value;
  parent.append(node);
  return node;
};

const leaf = (kind: LeafKind): DiscordNode => {
  switch (kind) {
    case "text": {
      const node = create("text");
      text(node);
      return node;
    }
    case "button":
    case "buttonNoText": {
      const node = create("button");
      node.customId = id("button");
      node.props["style"] = "Secondary";
      if (kind === "button") text(node, "B");
      return node;
    }
    case "select":
    case "selectNoOption": {
      const node = create("select");
      node.customId = id("select");
      if (kind === "select") {
        const option = create("option");
        option.props["label"] = "A";
        option.props["value"] = "a";
        node.append(option);
      }
      return node;
    }
    case "thumbnail":
    case "media": {
      const node = create(kind);
      node.props["url"] = "https://example.com/a.png";
      return node;
    }
    case "separator":
      return create("separator");
  }
};

const block = (spec: BlockSpec): DiscordNode => {
  switch (spec.kind) {
    case "section": {
      const node = create("section");
      for (let i = 0; i < spec.textChildren; i++) text(node);
      if (spec.accessory !== null) node.append(leaf(spec.accessory));
      return node;
    }
    case "row":
    case "gallery":
    case "container": {
      const node = create(spec.kind === "row" ? "actionRow" : spec.kind);
      for (const child of spec.children) node.append(leaf(child));
      return node;
    }
  }
};

const build = (tree: Tree): DiscordNode => {
  counter = 0;
  const root = create("#root");
  for (const leafKind of tree.leaves) root.append(leaf(leafKind));
  for (const spec of tree.blocks) root.append(block(spec));
  return root;
};

const shape = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(shape);
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ["type", "components", "accessory", "items", "component"]) {
    if (record[key] !== undefined) out[key] = shape(record[key]);
  }
  return out;
};

const compare = (current: Tree) => {
  // Rebuild for each serializer so neither sees a mutated tree.
  const root1 = build(current);
  const root2 = build(current);
  let node: { ok: true; shape: unknown } | { ok: false; error: string } = { ok: false, error: "" };
  try {
    node = { ok: true, shape: shape(serializeMessage(root1).components) };
  } catch (error) {
    node = { ok: false, error: String(error) };
  }
  let json: { ok: true; shape: unknown } | { ok: false; error: string } = { ok: false, error: "" };
  try {
    json = { ok: true, shape: shape(serializeJsonMessage(root2).components) };
  } catch (error) {
    json = { ok: false, error: String(error) };
  }
  return { node, json };
};

type FieldKind =
  | "textInput"
  | "select"
  | "selectNoOption"
  | "checkbox"
  | "checkboxGroup"
  | "radioGroup"
  | "fileUpload"
  | "userSelect"
  | "roleSelect"
  | "channelSelect"
  | "mentionableSelect";

interface ModalSpec {
  readonly labels: ReadonlyArray<ReadonlyArray<FieldKind>>;
  readonly loose: ReadonlyArray<FieldKind>;
  readonly texts: number;
}

const fieldArb: fc.Arbitrary<FieldKind> = fc.constantFrom<FieldKind>(
  "textInput",
  "select",
  "selectNoOption",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
  "userSelect",
  "roleSelect",
  "channelSelect",
  "mentionableSelect",
);

const modalArb: fc.Arbitrary<ModalSpec> = fc.record({
  labels: fc.array(fc.array(fieldArb, { maxLength: 3 }), { maxLength: 6 }),
  loose: fc.array(fieldArb, { maxLength: 2 }),
  texts: fc.nat({ max: 3 }),
});

const modalField = (kind: FieldKind): DiscordNode => {
  const node = create(kind);
  node.customId = id(kind);
  if (kind === "select" || kind === "checkboxGroup" || kind === "radioGroup") {
    const options = kind === "select" ? 1 : 0;
    for (let i = 0; i < options; i++) {
      const option = create("option");
      option.props["label"] = "A";
      option.props["value"] = "a";
      node.append(option);
    }
  }
  return node;
};

const buildModalTree = (spec: ModalSpec): DiscordNode => {
  counter = 0;
  const modal = create("modal");
  modal.customId = id("modal");
  modal.props["title"] = "T";
  for (let i = 0; i < spec.texts; i++) text(modal);
  for (const fields of spec.labels) {
    const label = create("label");
    label.props["label"] = "L";
    for (const field of fields) label.append(modalField(field));
    modal.append(label);
  }
  for (const field of spec.loose) modal.append(modalField(field));
  return modal;
};

const modalOutcome = (spec: ModalSpec, worker: boolean) => {
  const modal = buildModalTree(spec);
  try {
    const value = worker
      ? buildJsonModal(modal)
      : (buildModal(modal) as unknown as { toJSON(): unknown }).toJSON();
    return { ok: true as const, shape: shape(value) };
  } catch (error) {
    return { ok: false as const, error: String(error) };
  }
};

describe("discord wire parity", () => {
  it("accepts and rejects the same random message trees", () => {
    fc.assert(
      fc.property(treeArb, (current) => {
        const { node, json } = compare(current);
        if (json.ok !== node.ok) {
          console.error("MISMATCH", JSON.stringify(current), node, json);
        }
        expect(json.ok, "gateway and Worker wires disagree on acceptance").toBe(node.ok);
        if (node.ok && json.ok) {
          expect(json.shape).toEqual(node.shape);
        }
      }),
      { numRuns: 400, endOnFailure: true },
    );
  });

  it("accepts and rejects the same random modals", () => {
    fc.assert(
      fc.property(modalArb, (spec) => {
        const node = modalOutcome(spec, false);
        const json = modalOutcome(spec, true);
        if (json.ok !== node.ok) {
          console.error("MODAL MISMATCH", JSON.stringify(spec), node, json);
        }
        expect(json.ok, "gateway and Worker modal rules disagree").toBe(node.ok);
        if (node.ok && json.ok) expect(json.shape).toEqual(node.shape);
      }),
      { numRuns: 300, endOnFailure: true },
    );
  });
});
