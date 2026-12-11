import { Schema } from "effect";

/**
 * Component-tree validation.
 *
 * This is the structural half of "will the host serialize this?". The platform
 * serializers in `@arona/platform-discord` and `@arona/platform-slack` throw on
 * these shapes; checking a tree before rendering turns a crash into a list of
 * issues with paths.
 */

export const Platform = Schema.Literals(["discord", "slack"]);
export type Platform = Schema.Schema.Type<typeof Platform>;

/** One node of an Arona render tree, as JSON. */
export interface TreeNode {
  readonly tag: string;
  readonly text?: string | undefined;
  readonly attrs?: Readonly<Record<string, string>> | undefined;
  readonly children?: ReadonlyArray<TreeNode> | undefined;
}

export const TreeNode: Schema.Codec<TreeNode, TreeNode> = Schema.Struct({
  tag: Schema.String,
  text: Schema.optional(Schema.String),
  attrs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  children: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<TreeNode, TreeNode> => TreeNode)),
  ),
});

export const ValidateTreeInput = Schema.Struct({
  platform: Platform,
  nodes: Schema.Array(TreeNode),
});
export type ValidateTreeInput = Schema.Schema.Type<typeof ValidateTreeInput>;

export const IssueCode = Schema.Literals([
  "unknown-tag",
  "bad-parent",
  "missing-child",
  "too-many-children",
  "missing-text",
  "missing-attr",
  "bad-accessory",
  "duplicate-id",
  "too-deep",
  "too-large",
  "empty-root",
]);
export type IssueCode = Schema.Schema.Type<typeof IssueCode>;

export const ValidationIssue = Schema.Struct({
  /** Path to the node, such as `nodes[0].children[2]`. */
  path: Schema.String,
  code: IssueCode,
  message: Schema.String,
  hint: Schema.String,
});
export type ValidationIssue = Schema.Schema.Type<typeof ValidationIssue>;

export const TreeValidation = Schema.Struct({
  /** True when there are no errors. Warnings do not make a tree invalid. */
  valid: Schema.Boolean,
  nodeCount: Schema.Finite,
  errors: Schema.Array(ValidationIssue),
  warnings: Schema.Array(ValidationIssue),
});
export type TreeValidation = Schema.Schema.Type<typeof TreeValidation>;

/** The parent tag reported for top-level nodes. */
const TOP = "#root";
/** The maximum depth and size the validator walks before refusing. */
const MAX_DEPTH = 32;
const MAX_NODES = 5_000;

interface Rule {
  /** Parent tags that may contain this tag; `TOP` for top-level nodes. */
  readonly parents: ReadonlyArray<string>;
  readonly minChildren?: number;
  readonly maxChildren?: number;
  /** Child tags, when the parent is restricted to a set. */
  readonly childTags?: ReadonlyArray<string>;
  /** The node must carry non-empty text. */
  readonly requiresText?: boolean;
  /** A required attribute name. */
  readonly requiresAttr?: string;
  /** The node must be a section accessory (`attrs.role === "accessory"`). */
  readonly accessory?: boolean;
}

const TOP_LEVEL = [TOP, "fragment"];
/** Children of a container or fragment are ordinary top-level components. */
const INSIDE_TOP_LEVEL = [TOP, "fragment", "container"];

const discordActionTags = [
  "button",
  "linkButton",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
] as const;

const discordSelectTags = [
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
] as const;

const discordModalFieldTags = [
  "textInput",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
] as const;

const discordRules: Readonly<Record<string, Rule>> = {
  fragment: { parents: INSIDE_TOP_LEVEL },
  container: { parents: TOP_LEVEL },
  text: { parents: [...INSIDE_TOP_LEVEL, "section", "modal"] },
  section: { parents: INSIDE_TOP_LEVEL, minChildren: 1 },
  actionRow: { parents: INSIDE_TOP_LEVEL, maxChildren: 5 },
  gallery: { parents: INSIDE_TOP_LEVEL, minChildren: 1, childTags: ["media", "canvas"] },
  file: { parents: INSIDE_TOP_LEVEL },
  separator: { parents: INSIDE_TOP_LEVEL },
  thumbnail: { parents: ["section"], accessory: true },
  button: { parents: ["actionRow", "section"], requiresText: true },
  linkButton: { parents: ["actionRow", "section"], requiresText: true },
  media: { parents: ["gallery"] },
  canvas: { parents: ["gallery"] },
  option: { parents: ["select", "checkboxGroup", "radioGroup"], requiresAttr: "value" },
  select: {
    parents: ["actionRow"],
    minChildren: 1,
    maxChildren: 25,
    childTags: ["option"],
  },
  userSelect: { parents: ["actionRow", "label"] },
  roleSelect: { parents: ["actionRow", "label"] },
  mentionableSelect: { parents: ["actionRow", "label"] },
  channelSelect: { parents: ["actionRow", "label"] },
  modal: { parents: [TOP], minChildren: 1, maxChildren: 5, childTags: ["text", "label"] },
  label: {
    parents: ["modal"],
    minChildren: 1,
    maxChildren: 1,
    childTags: [...discordModalFieldTags],
    requiresAttr: "label",
  },
  textInput: { parents: ["label"] },
  checkbox: { parents: ["label"] },
  checkboxGroup: { parents: ["label"], minChildren: 1, maxChildren: 25, childTags: ["option"] },
  radioGroup: { parents: ["label"], minChildren: 1, maxChildren: 25, childTags: ["option"] },
  fileUpload: { parents: ["label"] },
};

const slackRules: Readonly<Record<string, Rule>> = {
  blocks: { parents: [TOP, "blocks"] },
  section: { parents: [TOP, "blocks"], minChildren: 1, maxChildren: 2 },
  text: { parents: ["section"] },
  markdown: { parents: ["section"] },
  actions: { parents: [TOP, "blocks"], minChildren: 1, maxChildren: 25, childTags: ["button"] },
  button: { parents: ["actions", "section"], requiresText: true },
  divider: { parents: [TOP, "blocks"] },
};

const rulesFor = (platform: Platform): Readonly<Record<string, Rule>> =>
  platform === "discord" ? discordRules : slackRules;

const accessoryTags = new Set(["button", "linkButton", "thumbnail"]);

const interactiveTags = new Set([
  "button",
  "linkButton",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
  "modal",
  "textInput",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
]);

const idOf = (node: TreeNode): string | undefined => {
  const attrs = node.attrs;
  if (attrs === undefined) return undefined;
  return attrs["customId"] ?? attrs["actionId"];
};

interface Walk {
  readonly platform: Platform;
  readonly rules: Readonly<Record<string, Rule>>;
  readonly errors: ValidationIssue[];
  readonly warnings: ValidationIssue[];
  readonly ids: Map<string, string>;
  count: number;
  stopped: boolean;
}

const add = (
  walk: Walk,
  severity: "errors" | "warnings",
  path: string,
  code: IssueCode,
  message: string,
  hint: string,
): void => {
  walk[severity].push({ path, code, message, hint });
};

const childrenOf = (node: TreeNode): ReadonlyArray<TreeNode> => node.children ?? [];

const textOf = (node: TreeNode): string => node.text ?? childrenOf(node).map(textOf).join("");

const labelOf = (node: TreeNode): string => {
  const text = textOf(node).trim();
  return text.length === 0 ? `<${node.tag}>` : text.slice(0, 40);
};

const checkAccessory = (walk: Walk, node: TreeNode, path: string): void => {
  const accessories = childrenOf(node).filter((child) => child.attrs?.["role"] === "accessory");
  if (accessories.length === 0) {
    add(
      walk,
      "errors",
      path,
      "bad-accessory",
      `Section ${labelOf(node)} has no accessory.`,
      'Add a Button or Thumbnail child with attrs.role = "accessory".',
    );
    return;
  }
  if (accessories.length > 1) {
    add(
      walk,
      "warnings",
      path,
      "bad-accessory",
      `Section ${labelOf(node)} has ${accessories.length} accessories; the host renders the first.`,
      "Keep exactly one accessory child.",
    );
  }
  for (const accessory of accessories) {
    if (!accessoryTags.has(accessory.tag)) {
      add(
        walk,
        "errors",
        path,
        "bad-accessory",
        `Section accessory is <${accessory.tag}>, but only button, linkButton, or thumbnail fit.`,
        "Replace the accessory with a Button or Thumbnail.",
      );
    }
  }
};

const checkActionRow = (walk: Walk, node: TreeNode, path: string): void => {
  const children = childrenOf(node);
  const selects = children.filter((child) =>
    (discordSelectTags as ReadonlyArray<string>).includes(child.tag),
  );
  if (selects.length > 1 || (selects.length === 1 && children.length > 1)) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `Action row ${labelOf(node)} mixes a select menu with other components.`,
      "A select menu occupies its own action row; move other components to a second row.",
    );
  }
  if (children.length > 5) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `Action row ${labelOf(node)} has ${children.length} children; Discord allows 5.`,
      "Split the components across multiple action rows.",
    );
  }
  if (children.length === 0) {
    add(
      walk,
      "warnings",
      path,
      "missing-child",
      `Action row ${labelOf(node)} is empty and renders nothing.`,
      "Add a Button or Select, or remove the row.",
    );
  }
};

const checkModal = (walk: Walk, node: TreeNode, path: string): void => {
  const children = childrenOf(node);
  const labels = children.filter((child) => child.tag === "label").length;
  if (labels > 5) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `Modal ${labelOf(node)} has ${labels} labels; Discord allows 5.`,
      "Move the extra fields into a second modal or drop them.",
    );
  }
  for (const child of children) {
    if (child.tag !== "text" && child.tag !== "label") {
      add(
        walk,
        "errors",
        path,
        "bad-parent",
        `Modal child <${child.tag}> is unsupported; a modal holds Text and Label nodes.`,
        "Wrap fields in a Label and keep plain text in a Text node.",
      );
    }
  }
  if (children.length === 0) {
    add(
      walk,
      "errors",
      path,
      "missing-child",
      `Modal ${labelOf(node)} has no components.`,
      "Add at least one Label with one field.",
    );
  }
};

const checkLabel = (walk: Walk, node: TreeNode, path: string): void => {
  const fields = childrenOf(node).filter((child) =>
    (discordModalFieldTags as ReadonlyArray<string>).includes(child.tag),
  );
  if (fields.length !== 1) {
    add(
      walk,
      "errors",
      path,
      "missing-child",
      `Label ${labelOf(node)} has ${fields.length} modal fields; exactly one is required.`,
      "Keep one TextInput, Select, Checkbox, or RadioGroup inside the label.",
    );
  }
  const label = node.attrs?.["label"];
  if (label === undefined || label.trim().length === 0) {
    add(
      walk,
      "errors",
      path,
      "missing-attr",
      `Label ${labelOf(node)} has no label text.`,
      "Set attrs.label to the field caption.",
    );
  }
};

const checkOptions = (walk: Walk, node: TreeNode, path: string): void => {
  const options = childrenOf(node).filter((child) => child.tag === "option");
  if (options.length === 0) {
    add(
      walk,
      "errors",
      path,
      "missing-child",
      `${node.tag} ${labelOf(node)} has no Option children.`,
      "Add at least one Option with a value.",
    );
  }
  if (options.length > 25) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `${node.tag} ${labelOf(node)} has ${options.length} options; Discord allows 25.`,
      "Reduce the option list to 25 or fewer.",
    );
  }
};

const checkSlackSection = (walk: Walk, node: TreeNode, path: string): void => {
  const children = childrenOf(node);
  const textChildren = children.filter((child) => child.tag === "text" || child.tag === "markdown");
  const accessories = children.filter((child) => child.attrs?.["role"] === "accessory");
  if (textChildren.length === 0) {
    add(
      walk,
      "errors",
      path,
      "missing-child",
      `Section ${labelOf(node)} has no Text or Markdown child.`,
      "Add one Text or Markdown child.",
    );
  }
  if (textChildren.length > 1) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `Section ${labelOf(node)} has ${textChildren.length} text children; Slack allows one.`,
      "Merge the text or move it into another section.",
    );
  }
  if (accessories.length > 1) {
    add(
      walk,
      "errors",
      path,
      "bad-accessory",
      `Section ${labelOf(node)} has ${accessories.length} accessories; Slack allows one.`,
      "Keep one Button accessory.",
    );
  }
  for (const accessory of accessories) {
    if (accessory.tag !== "button") {
      add(
        walk,
        "errors",
        path,
        "bad-accessory",
        `Section accessory is <${accessory.tag}>, but Slack sections accept a Button.`,
        "Replace the accessory with a Button.",
      );
    }
  }
};

const perTagChecks = (walk: Walk, node: TreeNode, path: string): void => {
  if (node.tag === "section") {
    if (walk.platform === "slack") checkSlackSection(walk, node, path);
    else checkAccessory(walk, node, path);
  }
  if (node.tag === "actionRow" && walk.platform === "discord") {
    checkActionRow(walk, node, path);
  }
  if (node.tag === "modal" && walk.platform === "discord") checkModal(walk, node, path);
  if (node.tag === "label" && walk.platform === "discord") checkLabel(walk, node, path);
  if (node.tag === "select" || node.tag === "checkboxGroup" || node.tag === "radioGroup") {
    checkOptions(walk, node, path);
  }
  if (walk.platform === "slack" && node.tag === "actions") {
    const buttons = childrenOf(node).filter((child) => child.tag === "button");
    if (buttons.length === 0) {
      add(
        walk,
        "errors",
        path,
        "missing-child",
        `Actions ${labelOf(node)} has no Buttons.`,
        "Add at least one Button.",
      );
    }
  }
};

const visit = (
  walk: Walk,
  node: TreeNode,
  path: string,
  parentTag: string,
  depth: number,
): void => {
  if (walk.stopped) return;
  walk.count += 1;
  if (walk.count > MAX_NODES) {
    walk.stopped = true;
    add(
      walk,
      "errors",
      path,
      "too-large",
      `The tree has more than ${MAX_NODES} nodes; validation stopped.`,
      "Validate one render at a time instead of a whole session.",
    );
    return;
  }
  if (depth > MAX_DEPTH) {
    walk.stopped = true;
    add(
      walk,
      "errors",
      path,
      "too-deep",
      `The tree nests deeper than ${MAX_DEPTH} levels; validation stopped.`,
      "Flatten the tree; deep nesting is almost always a cycle in the view.",
    );
    return;
  }

  const rule = walk.rules[node.tag];
  if (rule === undefined) {
    add(
      walk,
      "errors",
      path,
      "unknown-tag",
      `<${node.tag}> is not a ${walk.platform} vocabulary tag.`,
      `Use one of: ${Object.keys(walk.rules).sort().join(", ")}.`,
    );
    return;
  }

  if (!rule.parents.includes(parentTag)) {
    const expected =
      rule.parents.length === 1 && rule.parents[0] === TOP
        ? "the top level"
        : rule.parents
            .map((parent) => (parent === TOP ? "the top level" : `<${parent}>`))
            .join(" or ");
    add(
      walk,
      "errors",
      path,
      "bad-parent",
      `<${node.tag}> cannot be inside ${parentTag === TOP ? "the top level" : `<${parentTag}>`}; it belongs in ${expected}.`,
      `Move <${node.tag}> into ${expected}.`,
    );
  }

  if (rule.accessory && node.attrs?.["role"] !== "accessory") {
    add(
      walk,
      "errors",
      path,
      "bad-accessory",
      `<${node.tag}> must be a section accessory.`,
      'Set attrs.role = "accessory" on the node.',
    );
  }

  if (rule.requiresText === true && textOf(node).trim().length === 0) {
    add(
      walk,
      "errors",
      path,
      "missing-text",
      `<${node.tag}> ${labelOf(node)} has no text; the platform requires a label.`,
      "Add a text child or node.text.",
    );
  }

  if (rule.requiresAttr !== undefined) {
    const value = node.attrs?.[rule.requiresAttr];
    if (value === undefined || value.trim().length === 0) {
      add(
        walk,
        "errors",
        path,
        "missing-attr",
        `<${node.tag}> ${labelOf(node)} is missing attrs.${rule.requiresAttr}.`,
        `Set attrs.${rule.requiresAttr} to a non-empty string.`,
      );
    }
  }

  const children = childrenOf(node);
  if (rule.minChildren !== undefined && children.length < rule.minChildren) {
    add(
      walk,
      "errors",
      path,
      "missing-child",
      `<${node.tag}> ${labelOf(node)} needs at least ${rule.minChildren} child; it has ${children.length}.`,
      `Add a child to <${node.tag}>.`,
    );
  }
  if (rule.maxChildren !== undefined && children.length > rule.maxChildren) {
    add(
      walk,
      "errors",
      path,
      "too-many-children",
      `<${node.tag}> ${labelOf(node)} has ${children.length} children; the limit is ${rule.maxChildren}.`,
      `Split the children of <${node.tag}>.`,
    );
  }
  if (rule.childTags !== undefined) {
    for (const [position, child] of children.entries()) {
      if (!rule.childTags.includes(child.tag)) {
        add(
          walk,
          "errors",
          `${path}.children[${position}]`,
          "bad-parent",
          `<${child.tag}> cannot be a child of <${node.tag}>.`,
          `<${node.tag}> accepts ${rule.childTags.map((tag) => `<${tag}>`).join(", ")}.`,
        );
      }
    }
  }

  if (interactiveTags.has(node.tag)) {
    const id = idOf(node);
    if (id === undefined || id.trim().length === 0) {
      add(
        walk,
        "warnings",
        path,
        "missing-attr",
        `<${node.tag}> ${labelOf(node)} has no custom id; Arona generates one per render.`,
        "Give long-lived buttons an explicit customId when their identity must be stable.",
      );
    } else {
      const previous = walk.ids.get(id);
      if (previous !== undefined) {
        walk.ids.set(id, path);
        add(
          walk,
          "warnings",
          path,
          "duplicate-id",
          `Custom id ${JSON.stringify(id)} is also used at ${previous}.`,
          "Discord routes interactions by custom id; make every interactive id unique.",
        );
      } else {
        walk.ids.set(id, path);
      }
    }
  }

  perTagChecks(walk, node, path);

  for (const [position, child] of children.entries()) {
    visit(walk, child, `${path}.children[${position}]`, node.tag, depth + 1);
  }
};

/** Validates a list of top-level nodes for one platform. */
export const validateTree = (
  platform: Platform,
  nodes: ReadonlyArray<TreeNode>,
): TreeValidation => {
  const walk: Walk = {
    platform,
    rules: rulesFor(platform),
    errors: [],
    warnings: [],
    ids: new Map(),
    count: 0,
    stopped: false,
  };
  if (nodes.length === 0) {
    add(walk, "warnings", "nodes", "empty-root", "The tree is empty.", "Add at least one node.");
  }
  for (const [position, node] of nodes.entries()) {
    visit(walk, node, `nodes[${position}]`, TOP, 0);
  }
  return {
    valid: walk.errors.length === 0,
    nodeCount: walk.count,
    errors: walk.errors,
    warnings: walk.warnings,
  };
};

/** The tag lists the validator accepts, for documentation tools. */
export const vocabularyFor = (platform: Platform): ReadonlyArray<string> =>
  Object.keys(rulesFor(platform)).sort();
