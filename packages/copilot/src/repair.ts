import { Schema } from "effect";
import { Platform } from "./tree";

/**
 * Repairs a serialization error.
 *
 * The rules match the exact messages the Discord and Slack serializers throw.
 * A match returns a diagnosis and an ordered list of edits; nothing is applied
 * here, because the tree being repaired lives in the caller's process.
 */

export const RepairInput = Schema.Struct({
  platform: Platform,
  /** The serializer's error message, verbatim. */
  message: Schema.String,
});
export type RepairInput = Schema.Schema.Type<typeof RepairInput>;

export const RepairOp = Schema.Literals([
  "add",
  "move",
  "wrap",
  "remove",
  "set",
  "split",
  "replace",
]);
export type RepairOp = Schema.Schema.Type<typeof RepairOp>;

export const RepairAction = Schema.Struct({
  op: RepairOp,
  /** Node path or id the action targets. */
  path: Schema.String,
  detail: Schema.String,
});
export type RepairAction = Schema.Schema.Type<typeof RepairAction>;

export const RepairSuggestion = Schema.Struct({
  code: Schema.String,
  diagnosis: Schema.String,
  actions: Schema.Array(RepairAction),
  hint: Schema.String,
  /** A short source snippet showing the corrected shape. */
  example: Schema.optional(Schema.String),
});
export type RepairSuggestion = Schema.Schema.Type<typeof RepairSuggestion>;

export const RepairOutput = Schema.Struct({
  matched: Schema.Boolean,
  platform: Platform,
  suggestion: RepairSuggestion,
});
export type RepairOutput = Schema.Schema.Type<typeof RepairOutput>;

const action = (op: RepairOp, path: string, detail: string): RepairAction => ({
  op,
  path,
  detail,
});

const at = (match: RegExpMatchArray, index: number, fallback: string): string =>
  match[index] ?? fallback;

interface RepairRule {
  readonly platform?: Platform;
  readonly pattern: RegExp;
  readonly build: (match: RegExpMatchArray) => RepairSuggestion;
}

const rules: ReadonlyArray<RepairRule> = [
  {
    platform: "discord",
    pattern: /(\w+) must be inside an ActionRow/,
    build: (match) => ({
      code: "wrap-in-action-row",
      diagnosis: `<${at(match, 1, "the component")}> is interactive, and Discord only allows interactive components inside an action row.`,
      actions: [
        action(
          "wrap",
          at(match, 1, "the component"),
          "Create an ActionRow and move the component into it.",
        ),
      ],
      hint: "Wrap the component in ActionRow(h, { children: [component] }).",
      example:
        'ActionRow(h, {\n  children: [\n    Button(h, { onClick: Message.Clicked(), children: ["Run"] }),\n  ],\n})',
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) must be inside a Gallery/,
    build: (match) => ({
      code: "wrap-in-gallery",
      diagnosis: `<${at(match, 1, "the media node")}> is a gallery item and cannot render at the top level.`,
      actions: [
        action(
          "wrap",
          at(match, 1, "the media node"),
          "Create a Gallery and move the item into it.",
        ),
      ],
      hint: "Wrap Media, Thumbnail, and Canvas nodes in Gallery.",
      example: 'Gallery(h, { children: [Media(h, { url: "https://example.com/chart.png" })] })',
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) must be inside a Modal/,
    build: (match) => ({
      code: "move-into-modal",
      diagnosis: `<${at(match, 1, "the field")}> is a modal-only field and was rendered outside a modal.`,
      actions: [
        action(
          "move",
          at(match, 1, "the field"),
          "Render the field inside a Modal, wrapped in a Label.",
        ),
      ],
      hint: "Modal fields only exist while the modal is open; gate the modal on a model flag.",
      example:
        'model.open\n  ? Modal(h, {\n      title: "Feedback",\n      children: [Label(h, { label: "Summary", children: [TextInput(h, { name: "summary" })] })],\n    })\n  : false',
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) must be inside a Label, not directly in a Modal/,
    build: (match) => ({
      code: "wrap-in-label",
      diagnosis: `<${at(match, 1, "the field")}> is a modal field, and Discord requires every field to sit inside a Label with a caption.`,
      actions: [
        action("wrap", at(match, 1, "the field"), "Wrap the field in a Label and set attrs.label."),
      ],
      hint: "A Label holds exactly one field.",
      example:
        'Label(h, {\n  label: "Summary",\n  children: [TextInput(h, { name: "summary" })],\n})',
    }),
  },
  {
    platform: "discord",
    pattern: /Action row (\S+) can contain one select menu and nothing else/,
    build: (match) => ({
      code: "split-select-row",
      diagnosis: `Action row ${at(match, 1, "the row")} mixes a select menu with other components; Discord gives a select the whole row.`,
      actions: [
        action("split", at(match, 1, "the row"), "Keep the select in this row."),
        action("add", at(match, 1, "the row"), "Move every other child into a second ActionRow."),
      ],
      hint: "One select menu per action row, with no siblings.",
    }),
  },
  {
    platform: "discord",
    pattern: /Action row (\S+) can contain at most 5 components/,
    build: (match) => ({
      code: "split-action-row",
      diagnosis: `Action row ${at(match, 1, "the row")} holds more than five components.`,
      actions: [
        action("split", at(match, 1, "the row"), "Split the children into rows of five or fewer."),
      ],
      hint: "Discord allows at most five components in one action row.",
    }),
  },
  {
    platform: "discord",
    pattern: /Section (\S+) has no accessory/,
    build: (match) => ({
      code: "add-section-accessory",
      diagnosis: `Section ${at(match, 1, "the section")} has no accessory, and the Discord serializer requires one.`,
      actions: [
        action(
          "add",
          at(match, 1, "the section"),
          'Add a Button or Thumbnail child with attrs.role = "accessory".',
        ),
      ],
      hint: "Use a Button for an action, or a Thumbnail for an image.",
      example:
        'Section(h, {\n  accessory: Button(h, { onClick: Message.Clicked(), children: ["Open"] }),\n  children: [Text(h, "Release notes")],\n})',
    }),
  },
  {
    platform: "discord",
    pattern: /thumbnail must be a Section accessory/,
    build: () => ({
      code: "thumbnail-as-accessory",
      diagnosis: "A Thumbnail only renders as a section accessory.",
      actions: [
        action("move", "thumbnail", "Move the Thumbnail into a Section accessory."),
        action("set", "thumbnail", 'Set attrs.role = "accessory".'),
      ],
      hint: "Thumbnails cannot sit at the top level or inside a gallery.",
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) (\S+) must contain at least one Option/,
    build: (match) => ({
      code: "add-options",
      diagnosis: `${at(match, 1, "The select")} ${at(match, 2, "field")} has no Option children.`,
      actions: [action("add", at(match, 2, "the select"), "Add 1-25 Option children with values.")],
      hint: "Every select and option group needs at least one Option.",
      example: 'Option(h, { value: "yes", label: "Yes" })',
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) (\S+) can contain at most 25 Options/,
    build: (match) => ({
      code: "too-many-options",
      diagnosis: `${at(match, 1, "The select")} ${at(match, 2, "field")} has more than 25 options.`,
      actions: [
        action(
          "split",
          at(match, 2, "the select"),
          "Split the choices across two components or use pagination.",
        ),
      ],
      hint: "Discord allows at most 25 options per component.",
    }),
  },
  {
    platform: "discord",
    pattern: /Label (\S+) must contain exactly one modal field/,
    build: (match) => ({
      code: "label-field-count",
      diagnosis: `Label ${at(match, 1, "the label")} must hold exactly one field.`,
      actions: [
        action(
          "remove",
          at(match, 1, "the label"),
          "Remove extra fields, or move each into its own Label.",
        ),
      ],
      hint: "One Label, one field.",
    }),
  },
  {
    platform: "discord",
    pattern: /Label (\S+) has no label text/,
    build: (match) => ({
      code: "label-missing-caption",
      diagnosis: `Label ${at(match, 1, "the label")} has no caption.`,
      actions: [action("set", at(match, 1, "the label"), "Set attrs.label to the field caption.")],
      hint: "Discord shows the label caption above the field.",
    }),
  },
  {
    platform: "discord",
    pattern: /Modal (\S+) can contain at most 5 labels/,
    build: (match) => ({
      code: "modal-too-many-fields",
      diagnosis: `Modal ${at(match, 1, "the modal")} has more than five labels.`,
      actions: [
        action("split", at(match, 1, "the modal"), "Move the extra fields into a second modal."),
      ],
      hint: "Discord modals hold at most five fields.",
    }),
  },
  {
    platform: "discord",
    pattern: /Modal (\S+) must contain at least one component/,
    build: (match) => ({
      code: "empty-modal",
      diagnosis: `Modal ${at(match, 1, "the modal")} has no components.`,
      actions: [action("add", at(match, 1, "the modal"), "Add a Label with one field.")],
      hint: "A modal with no fields cannot open.",
    }),
  },
  {
    platform: "discord",
    pattern: /Unsupported modal child (\w+); use Text or Label/,
    build: (match) => ({
      code: "unsupported-modal-child",
      diagnosis: `Modal child <${at(match, 1, "node")}> is unsupported.`,
      actions: [
        action(
          "replace",
          at(match, 1, "the child"),
          "Replace the child with a Text or Label node.",
        ),
      ],
      hint: "Modals accept Text and Label children only.",
    }),
  },
  {
    platform: "discord",
    pattern: /Gallery (\S+) can contain only Media or Canvas/,
    build: (match) => ({
      code: "gallery-child",
      diagnosis: `Gallery ${at(match, 1, "the gallery")} contains a non-media child.`,
      actions: [
        action("move", at(match, 1, "the gallery"), "Move the child out of the gallery."),
        action("replace", at(match, 1, "the gallery"), "Or replace it with Media or Canvas."),
      ],
      hint: "Galleries hold Media and Canvas only.",
    }),
  },
  {
    platform: "discord",
    pattern: /uses an uploaded file, which the Worker profile does not support/,
    build: () => ({
      code: "worker-file-url",
      diagnosis: "Uploaded file buffers are not available in the Worker profile.",
      actions: [action("set", "file", "Use a public url instead of an uploaded buffer.")],
      hint: "Workers cannot stream a local attachment; pass a URL.",
    }),
  },
  {
    platform: "discord",
    pattern: /(\w+) (\S+) needs a pre-rendered url in the Worker profile/,
    build: (match) => ({
      code: "worker-canvas-url",
      diagnosis: `Canvas ${at(match, 2, "the canvas")} has no pre-rendered URL, and SVG rendering needs Resvg.`,
      actions: [
        action(
          "set",
          at(match, 2, "the canvas"),
          "Render the image elsewhere and set the url prop.",
        ),
      ],
      hint: "Workers use the URL path; the Node host can render SVG.",
    }),
  },
  {
    platform: "slack",
    pattern: /Button (\S+) must contain text/,
    build: (match) => ({
      code: "button-text",
      diagnosis: `Button ${at(match, 1, "the button")} has no text.`,
      actions: [action("add", at(match, 1, "the button"), "Add a text child.")],
      hint: "Slack buttons require plain text.",
      example: 'Button(h, { onClick: Message.Clicked(), children: ["Approve"] })',
    }),
  },
  {
    platform: "slack",
    pattern: /Section (\S+) must contain a Text or Markdown child/,
    build: (match) => ({
      code: "section-text",
      diagnosis: `Section ${at(match, 1, "the section")} has no text.`,
      actions: [action("add", at(match, 1, "the section"), "Add one Text or Markdown child.")],
      hint: "A Slack section needs exactly one text object.",
    }),
  },
  {
    platform: "slack",
    pattern: /Section (\S+) can contain only one Text or Markdown child/,
    build: (match) => ({
      code: "section-text-count",
      diagnosis: `Section ${at(match, 1, "the section")} has more than one text child.`,
      actions: [
        action(
          "remove",
          at(match, 1, "the section"),
          "Merge the text or move it into a second Section.",
        ),
      ],
      hint: "Slack sections hold one text object and one optional accessory.",
    }),
  },
  {
    platform: "slack",
    pattern: /Section (\S+) can contain only one accessory/,
    build: (match) => ({
      code: "section-accessory-count",
      diagnosis: `Section ${at(match, 1, "the section")} has more than one accessory.`,
      actions: [
        action("remove", at(match, 1, "the section"), "Keep exactly one accessory button."),
      ],
      hint: "A Slack section accepts one button accessory.",
    }),
  },
  {
    platform: "slack",
    pattern: /Section (\S+) accessory must be a Button/,
    build: (match) => ({
      code: "section-accessory-kind",
      diagnosis: `Section ${at(match, 1, "the section")} has a non-button accessory.`,
      actions: [
        action("replace", at(match, 1, "the section"), "Replace the accessory with a Button."),
      ],
      hint: "Slack sections only accept a button accessory.",
    }),
  },
  {
    platform: "slack",
    pattern: /Actions (\S+) can only contain Buttons/,
    build: (match) => ({
      code: "actions-child",
      diagnosis: `Actions ${at(match, 1, "the actions block")} contains a non-button child.`,
      actions: [
        action("remove", at(match, 1, "the actions block"), "Move the child out of Actions."),
      ],
      hint: "A Slack actions block holds buttons only.",
    }),
  },
  {
    platform: "slack",
    pattern: /Actions (\S+) must contain at least one Button/,
    build: (match) => ({
      code: "actions-empty",
      diagnosis: `Actions ${at(match, 1, "the actions block")} has no buttons.`,
      actions: [action("add", at(match, 1, "the actions block"), "Add at least one Button.")],
      hint: "An empty actions block serializes to nothing and throws.",
    }),
  },
  {
    platform: "slack",
    pattern: /Actions (\S+) can contain at most 25 elements/,
    build: (match) => ({
      code: "actions-too-large",
      diagnosis: `Actions ${at(match, 1, "the actions block")} has more than 25 elements.`,
      actions: [
        action("split", at(match, 1, "the actions block"), "Split the buttons across blocks."),
      ],
      hint: "Slack allows at most 25 elements per actions block.",
    }),
  },
  {
    platform: "slack",
    pattern: /button must be inside Actions or a Section accessory/,
    build: () => ({
      code: "wrap-button",
      diagnosis: "A Button was rendered outside Actions and outside a section accessory.",
      actions: [
        action("wrap", "button", "Move the Button into Actions, or make it the section accessory."),
      ],
      hint: "Slack buttons only render inside those two places.",
      example:
        'Actions(h, { children: [Button(h, { onClick: Message.Clicked(), children: ["Run"] })] })',
    }),
  },
  {
    platform: "slack",
    pattern: /(\w+) must be inside a Section, not a (\w+)/,
    build: (match) => ({
      code: "move-into-section",
      diagnosis: `<${at(match, 1, "the text node")}> was rendered inside ${at(match, 2, "the parent")} instead of a Section.`,
      actions: [
        action("move", at(match, 1, "the text node"), "Move the text node into a Section."),
      ],
      hint: "Text and Markdown nodes only render inside a Section.",
    }),
  },
  {
    platform: "slack",
    pattern: /Unsupported Slack block: (\w+)/,
    build: (match) => ({
      code: "unsupported-slack-block",
      diagnosis: `<${at(match, 1, "block")}> is not part of the Slack vocabulary.`,
      actions: [
        action("replace", "block", "Use section, actions, divider, text, markdown, or button."),
      ],
      hint: "The Slack vocabulary is intentionally small.",
    }),
  },
  {
    pattern: /Cannot insert <(\w+)> inside itself/,
    build: (match) => ({
      code: "cyclic-tree",
      diagnosis: `<${at(match, 1, "node")}> was inserted inside itself, which would make the tree cyclic.`,
      actions: [
        action(
          "move",
          at(match, 1, "node"),
          "Render a fresh element instead of reusing the ancestor node.",
        ),
      ],
      hint: "Views build elements; they must not move an existing node under its own descendant.",
    }),
  },
  {
    platform: "discord",
    pattern: /Unsupported modal field (\w+)/,
    build: (match) => ({
      code: "unsupported-modal-field",
      diagnosis: `<${at(match, 1, "field")}> is not a modal field.`,
      actions: [
        action(
          "replace",
          at(match, 1, "field"),
          "Use TextInput, Select, Checkbox, CheckboxGroup, RadioGroup, or FileUpload.",
        ),
      ],
      hint: "Modal fields live inside a Label.",
    }),
  },
  {
    platform: "discord",
    pattern: /Invalid select field (\S+)/,
    build: (match) => ({
      code: "invalid-select-field",
      diagnosis: `Select ${at(match, 1, "the select")} could not be serialized.`,
      actions: [
        action(
          "replace",
          at(match, 1, "the select"),
          "Use a Select or an auto-populated select tag.",
        ),
      ],
      hint: "Inside a modal, use Select, UserSelect, RoleSelect, MentionableSelect, or ChannelSelect.",
    }),
  },
];

const unmatched = (platform: Platform, message: string): RepairSuggestion => ({
  code: "unmatched",
  diagnosis: `No repair rule matches this ${platform} message.`,
  actions: [],
  hint: `Paste the first line of the serializer error verbatim. Received: ${JSON.stringify(message.slice(0, 200))}`,
});

/** Matches the error message against the repair table. */
export const repairError = (input: RepairInput): RepairOutput => {
  const normalized = input.message.trim();
  for (const rule of rules) {
    if (rule.platform !== undefined && rule.platform !== input.platform) continue;
    const match = rule.pattern.exec(normalized);
    if (match !== null) {
      return { matched: true, platform: input.platform, suggestion: rule.build(match) };
    }
  }
  return {
    matched: false,
    platform: input.platform,
    suggestion: unmatched(input.platform, normalized),
  };
};
