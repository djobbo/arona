import { Schema } from "effect";

/** The component vocabulary Arona renders, for authoring tools. */

export const ComponentCategory = Schema.Literals([
  "layout",
  "text",
  "action",
  "select",
  "modal",
  "media",
]);
export type ComponentCategory = Schema.Schema.Type<typeof ComponentCategory>;

export const ComponentInfo = Schema.Struct({
  name: Schema.String,
  platform: Schema.Literals(["discord", "slack"]),
  category: ComponentCategory,
  summary: Schema.String,
  /** Option names the element accepts, with `?` for optional. */
  options: Schema.Array(Schema.String),
  useWhen: Schema.String,
});
export type ComponentInfo = Schema.Schema.Type<typeof ComponentInfo>;

export const ListComponentsInput = Schema.Struct({
  /** Defaults to `all`. */
  platform: Schema.optional(Schema.Literals(["discord", "slack", "all"])),
  /** Case-insensitive match on name, summary, or category. */
  query: Schema.optional(Schema.String),
});
export type ListComponentsInput = Schema.Schema.Type<typeof ListComponentsInput>;

export const ListComponentsOutput = Schema.Struct({
  components: Schema.Array(ComponentInfo),
  total: Schema.Finite,
});
export type ListComponentsOutput = Schema.Schema.Type<typeof ListComponentsOutput>;

const discord = (entry: Omit<ComponentInfo, "platform">): ComponentInfo => ({
  ...entry,
  platform: "discord",
});

const slack = (entry: Omit<ComponentInfo, "platform">): ComponentInfo => ({
  ...entry,
  platform: "slack",
});

/** Static catalog of the public element helpers. */
export const componentCatalog: ReadonlyArray<ComponentInfo> = [
  discord({
    name: "Fragment",
    category: "layout",
    summary: "Groups several top-level components without adding a Discord component.",
    options: ["children"],
    useWhen: "A view returns more than one top-level component.",
  }),
  discord({
    name: "Container",
    category: "layout",
    summary: "A Components V2 container; the usual top-level grouping element.",
    options: ["children", "props?.accentColor", "props?.spoiler"],
    useWhen: "You want one card-like message with an accent color.",
  }),
  discord({
    name: "Section",
    category: "layout",
    summary: "Text content with one accessory, usually a Button or Thumbnail.",
    options: ["children", "accessory"],
    useWhen: "A row of text needs one action next to it.",
  }),
  discord({
    name: "ActionRow",
    category: "layout",
    summary: "A row of interactive components: buttons or one select menu.",
    options: ["children"],
    useWhen: "You render buttons or a select menu; five children at most.",
  }),
  discord({
    name: "Separator",
    category: "layout",
    summary: "A visual divider between Components V2 elements.",
    options: ["divider?", "spacing?"],
    useWhen: "Two groups of content need breathing room.",
  }),
  discord({
    name: "Text",
    category: "text",
    summary: "A Discord text display; children are rendered as markdown.",
    options: ["...content"],
    useWhen: "You show markdown, a heading, or a value.",
  }),
  discord({
    name: "Button",
    category: "action",
    summary: "An interactive button that sends a message when clicked.",
    options: ["children", "style?", "disabled?", "onClick?"],
    useWhen: "The user should trigger one message-shaped action.",
  }),
  discord({
    name: "LinkButton",
    category: "action",
    summary: "A button that opens a URL instead of sending an interaction.",
    options: ["children", "url", "disabled?"],
    useWhen: "The action is navigation, not a bot message.",
  }),
  discord({
    name: "Select",
    category: "select",
    summary: "A string select menu; occupies its whole action row.",
    options: ["children", "placeholder?", "disabled?", "minValues?", "maxValues?", "onChange?"],
    useWhen: "The user picks one or more of up to 25 static options.",
  }),
  discord({
    name: "Option",
    category: "select",
    summary: "One option of a select, checkbox group, or radio group.",
    options: ["value", "label?", "description?", "selected?", "emoji?"],
    useWhen: "You fill a Select, CheckboxGroup, or RadioGroup.",
  }),
  discord({
    name: "UserSelect",
    category: "select",
    summary: "A select menu populated with guild members.",
    options: ["placeholder?", "minValues?", "maxValues?", "defaultUsers?", "onChange?"],
    useWhen: "The user picks people.",
  }),
  discord({
    name: "RoleSelect",
    category: "select",
    summary: "A select menu populated with guild roles.",
    options: ["placeholder?", "minValues?", "maxValues?", "defaultRoles?", "onChange?"],
    useWhen: "The user picks roles.",
  }),
  discord({
    name: "MentionableSelect",
    category: "select",
    summary: "A select menu for members and roles together.",
    options: ["placeholder?", "defaultUsers?", "defaultRoles?", "onChange?"],
    useWhen: "The user picks a member or a role.",
  }),
  discord({
    name: "ChannelSelect",
    category: "select",
    summary: "A select menu populated with guild channels.",
    options: ["placeholder?", "channelTypes?", "defaultChannels?", "onChange?"],
    useWhen: "The user picks a channel.",
  }),
  discord({
    name: "Modal",
    category: "modal",
    summary: "A Discord modal with up to five Label-wrapped fields.",
    options: ["title", "children", "customId?", "onSubmit?"],
    useWhen: "You need more input than a select or buttons can carry.",
  }),
  discord({
    name: "Label",
    category: "modal",
    summary: "Groups one modal field with its caption and description.",
    options: ["label", "children", "description?"],
    useWhen: "Every modal field; a Label holds exactly one field.",
  }),
  discord({
    name: "TextInput",
    category: "modal",
    summary: "A short or paragraph text field inside a modal Label.",
    options: ["name?", "style?", "value?", "placeholder?", "required?", "minLength?", "maxLength?"],
    useWhen: "The user types text or a longer answer.",
  }),
  discord({
    name: "Checkbox",
    category: "modal",
    summary: "A single boolean field inside a modal Label.",
    options: ["name?", "defaultChecked?"],
    useWhen: "One yes/no choice is enough.",
  }),
  discord({
    name: "CheckboxGroup",
    category: "modal",
    summary: "A multi-select group of options inside a modal.",
    options: ["children", "name?", "minValues?", "maxValues?", "required?"],
    useWhen: "The user picks several of up to 25 options.",
  }),
  discord({
    name: "RadioGroup",
    category: "modal",
    summary: "A single-choice group of options inside a modal.",
    options: ["children", "name?", "required?"],
    useWhen: "The user picks exactly one of up to 25 options.",
  }),
  discord({
    name: "FileUpload",
    category: "modal",
    summary: "A file upload field inside a modal Label.",
    options: ["name?", "minValues?", "maxValues?", "fileTypes?", "required?"],
    useWhen: "The user attaches a file.",
  }),
  discord({
    name: "Gallery",
    category: "media",
    summary: "A gallery of media items.",
    options: ["children"],
    useWhen: "You show one or more images.",
  }),
  discord({
    name: "Media",
    category: "media",
    summary: "One image or video inside a Gallery.",
    options: ["url | file", "description?", "spoiler?"],
    useWhen: "A gallery needs an image.",
  }),
  discord({
    name: "Thumbnail",
    category: "media",
    summary: "A small image, used as a Section accessory.",
    options: ["url | file", "description?", "spoiler?"],
    useWhen: "A section needs a visual badge.",
  }),
  discord({
    name: "File",
    category: "media",
    summary: "A file attachment rendered as a Components V2 file.",
    options: ["url | file", "name?", "spoiler?"],
    useWhen: "You attach a document rather than an image.",
  }),
  discord({
    name: "Canvas",
    category: "media",
    summary: "An SVG rendered to PNG by the Node host.",
    options: ["svg?", "url?", "width?", "height?", "name?"],
    useWhen: "You draw a chart or card that text cannot express.",
  }),
  slack({
    name: "Section",
    category: "layout",
    summary: "A Block Kit section with one text object and one optional Button.",
    options: ["children", "accessory"],
    useWhen: "You show text, optionally with one button.",
  }),
  slack({
    name: "Actions",
    category: "action",
    summary: "A Block Kit actions row holding buttons.",
    options: ["children"],
    useWhen: "You render buttons.",
  }),
  slack({
    name: "Button",
    category: "action",
    summary: "A Block Kit button inside Actions or a Section accessory.",
    options: ["children", "style?", "onClick?"],
    useWhen: "The user should send an action.",
  }),
  slack({
    name: "Text",
    category: "text",
    summary: "Plain text inside a Section.",
    options: ["...content"],
    useWhen: "You show unformatted copy.",
  }),
  slack({
    name: "Markdown",
    category: "text",
    summary: "Slack mrkdwn inside a Section.",
    options: ["...content"],
    useWhen: "You show formatting or links.",
  }),
  slack({
    name: "Divider",
    category: "layout",
    summary: "A horizontal rule between blocks.",
    options: [],
    useWhen: "Two groups of blocks need separation.",
  }),
  slack({
    name: "Blocks",
    category: "layout",
    summary: "A pass-through grouping of top-level blocks.",
    options: ["children"],
    useWhen: "You compose reusable block groups.",
  }),
];

/** Filters the catalog; `all` is the default platform. */
export const listComponents = (input: ListComponentsInput): ListComponentsOutput => {
  const platform = input.platform ?? "all";
  const query = input.query?.trim().toLowerCase();
  const components = componentCatalog.filter((component) => {
    if (platform !== "all" && component.platform !== platform) return false;
    if (query === undefined || query.length === 0) return true;
    return [component.name, component.summary, component.category, component.useWhen]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
  return { components, total: components.length };
};
