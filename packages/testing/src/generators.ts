import { BotHost, type BotNode } from "@arona/core";
import fc from "fast-check";
import { Schema } from "effect";
import { InteractionDescriptor } from "./interaction";

/** A platform-neutral rendered tree, suitable for serializer properties. */
export interface NodeSpec {
  readonly tag: string;
  readonly text?: string | undefined;
  readonly attrs?: Readonly<Record<string, string>> | undefined;
  readonly children: ReadonlyArray<NodeSpec>;
}

/** Schema for a generated tree, so a generator's output can be validated. */
export const NodeSpec: Schema.Schema<NodeSpec> = Schema.Struct({
  tag: Schema.String,
  text: Schema.optional(Schema.String),
  attrs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  children: Schema.Array(Schema.suspend((): Schema.Schema<NodeSpec> => NodeSpec)),
});

const primitiveJson = (): fc.Arbitrary<Schema.Json> =>
  fc.oneof(
    fc.string(),
    fc.integer(),
    fc.double({ noNaN: true, noDefaultInfinity: true }),
    fc.boolean(),
    fc.constant(null),
  );

/** Arbitrary JSON with bounded depth, for payload and prop tests. */
export const arbitraryJson = (depth = 3): fc.Arbitrary<Schema.Json> => {
  const leaf = primitiveJson();
  if (depth <= 0) return leaf;
  const child = arbitraryJson(depth - 1);
  return fc.oneof(
    { weight: 3, arbitrary: leaf },
    fc.array(child, { maxLength: 4 }),
    fc.dictionary(fc.string(), child, { maxKeys: 4 }),
  );
};

/** Arbitrary component props: a JSON object with bounded depth. */
export const arbitraryProps = (depth = 2): fc.Arbitrary<Schema.JsonObject> =>
  fc.dictionary(fc.string(), arbitraryJson(depth), { maxKeys: 6 });

/** Arbitrary model state for component update properties. */
export const arbitraryModel = (depth = 2): fc.Arbitrary<Schema.JsonObject> =>
  fc.dictionary(fc.string(), arbitraryJson(depth), { maxKeys: 6 });

const tags = [
  "container",
  "text",
  "section",
  "actionRow",
  "button",
  "select",
  "divider",
  "modal",
  "textInput",
] as const;

const nodeAt = (depth: number): fc.Arbitrary<NodeSpec> =>
  fc.record({
    tag: fc.constantFrom(...tags),
    text: fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
    attrs: fc.option(
      fc.dictionary(fc.string({ maxLength: 8 }), fc.string({ maxLength: 20 }), { maxKeys: 4 }),
      { nil: undefined },
    ),
    children:
      depth <= 0
        ? fc.constant<ReadonlyArray<NodeSpec>>([])
        : fc.array(nodeAt(depth - 1), { maxLength: 4 }),
  });

/** Arbitrary rendered trees with bounded depth and width. */
export const arbitraryTree = (depth = 3): fc.Arbitrary<NodeSpec> => nodeAt(depth);

/** Arbitrary platform-neutral interactions, in the recorder's format. */
export const arbitraryInteraction = (): fc.Arbitrary<InteractionDescriptor> =>
  fc.oneof(
    fc.record({
      _tag: fc.constant("Button" as const),
      customId: fc.string({ minLength: 1, maxLength: 24 }),
    }),
    fc.record({
      _tag: fc.constant("Select" as const),
      customId: fc.string({ minLength: 1, maxLength: 24 }),
      values: fc.array(fc.string(), { maxLength: 4 }),
    }),
    fc.record({
      _tag: fc.constant("Modal" as const),
      customId: fc.string({ minLength: 1, maxLength: 24 }),
      values: fc.option(fc.dictionary(fc.string(), fc.string(), { maxKeys: 3 }), {
        nil: undefined,
      }),
    }),
    fc.record({
      _tag: fc.constant("SlackAction" as const),
      actionId: fc.string({ minLength: 1, maxLength: 24 }),
      value: fc.option(fc.string(), { nil: undefined }),
    }),
  );

/** Arbitrary interaction text, useful for asserting visible rendering. */
export const arbitraryText = (): fc.Arbitrary<string> =>
  fc.string({ maxLength: 80 }).filter((value) => !value.includes("\u0000"));

/** Materializes a generated tree into a real `BotNode` tree. */
export const treeToBotNode = (host: BotHost, spec: NodeSpec): BotNode => {
  const node = host.createElement(spec.tag);
  if (spec.text !== undefined) {
    const text = host.createText(spec.text);
    host.insertBefore(node, text, undefined);
  }
  for (const [name, value] of Object.entries(spec.attrs ?? {})) host.setAttr(node, name, value);
  for (const child of spec.children) host.insertBefore(node, treeToBotNode(host, child), undefined);
  return node;
};

/** A host configured for generated trees. */
export const treeHost = (prefix = "property"): BotHost => new BotHost({ name: "test", prefix });

/** Re-exported so generator tests do not need to know fast-check's layout. */
export const property = fc.property;
export const check = fc.assert;
