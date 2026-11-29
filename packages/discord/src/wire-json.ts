import { EMPTY_STRING } from "./constants";
import { collectModals, inputCustomId, isModalField, modalValues } from "./modal";
import type { AttachmentData, DiscordComponent, MessageAttachment } from "./model";
import type { DiscordNode } from "./node";
import type { MessageSnapshot } from "./types";
import type { DiscordWire } from "./wire";

type Json = Record<string, unknown>;

/** Encodes local files and SVG canvases into Discord upload descriptors. */
export interface AttachmentEncoder {
  readonly file: (data: AttachmentData, name: string) => MessageAttachment;
  readonly canvas: (
    svg: string,
    options: {
      readonly width: number;
      readonly name: string;
    },
  ) => MessageAttachment;
}

interface Emit {
  readonly files: MessageAttachment[];
  readonly encoder: AttachmentEncoder | undefined;
}

const value = (node: DiscordNode, name: string): unknown => node.props[name] ?? node.attrs[name];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isMessageComponent = (value: unknown): value is DiscordComponent =>
  isRecord(value) && typeof value["type"] === "number";

const messageComponents = (values: Json[]): ReadonlyArray<DiscordComponent> => {
  const out: DiscordComponent[] = [];
  for (const value of values) {
    if (!isMessageComponent(value)) throw new Error("Invalid Discord message component");
    out.push(value);
  }
  return out;
};

const uploadedUrl = (attachment: MessageAttachment): string => `attachment://${attachment.name}`;

const stringValue = (node: DiscordNode, name: string): string | undefined => {
  const found = value(node, name);
  if (typeof found === "string") return found;
  if (typeof found === "number" || typeof found === "boolean") return String(found);
  return undefined;
};

const numberValue = (node: DiscordNode, name: string): number | undefined => {
  const found = value(node, name);
  if (found === undefined || found === null || found === "") return undefined;
  const parsed = Number(found);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const booleanValue = (node: DiscordNode, name: string): boolean | undefined => {
  const found = value(node, name);
  if (found === undefined || found === null) return undefined;
  if (typeof found === "boolean") return found;
  return found !== "false";
};

const arrayValue = (node: DiscordNode, name: string): ReadonlyArray<unknown> | undefined => {
  const found = value(node, name);
  return Array.isArray(found) ? found : undefined;
};

const stringArrayValue = (node: DiscordNode, name: string): ReadonlyArray<string> | undefined => {
  const found = arrayValue(node, name);
  return found?.filter((item): item is string => typeof item === "string");
};

const labelOf = (node: DiscordNode): string => node.textContent();

const emojiValue = (node: DiscordNode): unknown => {
  const emoji = value(node, "emoji");
  if (typeof emoji === "string") return { name: emoji };
  return emoji;
};

const buttonStyles: Record<string, number> = {
  Primary: 1,
  Secondary: 2,
  Success: 3,
  Danger: 4,
};

const buttonStyle = (node: DiscordNode): number => {
  const found = value(node, "style");
  if (typeof found === "number" && (found === 1 || found === 2 || found === 3 || found === 4)) {
    return found;
  }
  if (typeof found === "string" && Object.hasOwn(buttonStyles, found))
    return buttonStyles[found] as number;
  return 2;
};

const textInputStyle = (node: DiscordNode): number => {
  const found = value(node, "style");
  return found === "Paragraph" || found === 2 ? 2 : 1;
};

const colorNames: Record<string, number> = {
  Red: 0xed4245,
  Green: 0x57f287,
  Blue: 0x3498db,
  Yellow: 0xfee75c,
  Purple: 0x9b59b6,
  Orange: 0xe67e22,
  Pink: 0xeb459e,
  White: 0xffffff,
  Black: 0x000000,
  Default: 0x000000,
};

const resolveColor = (input: string): number | undefined => {
  if (/^#[0-9a-f]{6}$/i.test(input)) return Number.parseInt(input.slice(1), 16);
  if (/^[0-9a-f]{6}$/i.test(input)) return Number.parseInt(input, 16);
  return colorNames[input];
};

const mediaItem = (node: DiscordNode, emit: Emit): Json | null => {
  const description = stringValue(node, "description");
  const spoiler = booleanValue(node, "spoiler");
  const url = stringValue(node, "url");
  if (url) {
    return {
      media: { url },
      ...(description ? { description } : {}),
      ...(spoiler !== undefined ? { spoiler } : {}),
    };
  }
  const file = value(node, "file") as AttachmentData | undefined;
  if (file !== undefined) {
    if (emit.encoder === undefined) {
      throw new Error(
        `Media ${node.id} uses an uploaded file, which the Worker profile does not support; use a URL`,
      );
    }
    const attachment = emit.encoder.file(file, stringValue(node, "name") ?? `${node.id}.png`);
    emit.files.push(attachment);
    return {
      media: { url: uploadedUrl(attachment) },
      ...(description ? { description } : {}),
      ...(spoiler !== undefined ? { spoiler } : {}),
    };
  }
  return null;
};

const thumbnailItem = (node: DiscordNode, emit: Emit): Json | null => {
  const description = stringValue(node, "description");
  const spoiler = booleanValue(node, "spoiler");
  const url = stringValue(node, "url");
  if (url) {
    return {
      type: 11,
      media: { url },
      ...(description ? { description } : {}),
      ...(spoiler !== undefined ? { spoiler } : {}),
    };
  }
  const file = value(node, "file") as AttachmentData | undefined;
  if (file === undefined) return null;
  if (emit.encoder === undefined) {
    throw new Error(
      `Thumbnail ${node.id} uses an uploaded file, which the Worker profile does not support; use a URL`,
    );
  }
  const attachment = emit.encoder.file(file, stringValue(node, "name") ?? `${node.id}.png`);
  emit.files.push(attachment);
  return {
    type: 11,
    media: { url: uploadedUrl(attachment) },
    ...(description ? { description } : {}),
    ...(spoiler !== undefined ? { spoiler } : {}),
  };
};

const canvasItem = (node: DiscordNode, emit: Emit): Json | null => {
  const url = stringValue(node, "url");
  if (url) return { media: { url } };
  const svg = stringValue(node, "svg");
  if (svg === undefined) return null;
  if (emit.encoder === undefined) {
    throw new Error(
      `Canvas ${node.id} needs a pre-rendered url in the Worker profile; SVG rendering requires Resvg`,
    );
  }
  const attachment = emit.encoder.canvas(svg, {
    width: numberValue(node, "width") ?? 800,
    name: stringValue(node, "name") ?? `${node.id}.png`,
  });
  emit.files.push(attachment);
  return { media: { url: uploadedUrl(attachment) } };
};

const serializeButton = (node: DiscordNode): Json | null => {
  const label = stringValue(node, "label") ?? labelOf(node);
  const emoji = emojiValue(node);
  const customId = node.customId ?? stringValue(node, "customId") ?? node.id;
  const labelValue = label || (emoji === undefined ? EMPTY_STRING : undefined);
  return {
    type: 2,
    style: buttonStyle(node),
    custom_id: customId,
    ...(labelValue !== undefined ? { label: labelValue } : {}),
    ...(emoji !== undefined ? { emoji } : {}),
    disabled: booleanValue(node, "disabled") ?? false,
  };
};

const serializeLinkButton = (node: DiscordNode): Json | null => {
  const url = stringValue(node, "url");
  if (!url) return null;
  return {
    type: 2,
    style: 5,
    url,
    label: (stringValue(node, "label") ?? labelOf(node)) || EMPTY_STRING,
    disabled: booleanValue(node, "disabled") ?? false,
  };
};

const serializeOption = (node: DiscordNode): Json | null => {
  const optionValue = stringValue(node, "value");
  if (!optionValue) return null;
  const description = stringValue(node, "description");
  const emoji = emojiValue(node);
  return {
    value: optionValue,
    label: stringValue(node, "label") ?? labelOf(node) ?? optionValue,
    default: booleanValue(node, "selected") ?? false,
    ...(description ? { description } : {}),
    ...(emoji !== undefined ? { emoji } : {}),
  };
};

const selectBaseData = (node: DiscordNode): Json => {
  const placeholder = stringValue(node, "placeholder");
  const minValues = numberValue(node, "minValues");
  const maxValues = numberValue(node, "maxValues");
  const required = booleanValue(node, "required");
  return {
    custom_id: inputCustomId(node),
    ...(placeholder ? { placeholder } : {}),
    ...(minValues !== undefined ? { min_values: minValues } : {}),
    ...(maxValues !== undefined ? { max_values: maxValues } : {}),
    disabled: booleanValue(node, "disabled") ?? false,
    ...(required !== undefined ? { required } : {}),
  };
};

const defaultValues = (
  node: DiscordNode,
  kind: "user" | "role" | "channel",
): ReadonlyArray<{ id: string; type: string }> => {
  const explicit = arrayValue(node, "defaultValues");
  if (explicit) {
    return explicit.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as { id?: unknown; type?: unknown };
      if (typeof record.id !== "string" || record.type !== kind) return [];
      return [{ id: record.id, type: kind }];
    });
  }
  const prop =
    kind === "user" ? "defaultUsers" : kind === "role" ? "defaultRoles" : "defaultChannels";
  return (stringArrayValue(node, prop) ?? []).map((id) => ({ id, type: kind }));
};

const serializeStringSelect = (node: DiscordNode): Json | null => {
  const options = node.children
    .filter((child) => child.tag === "option")
    .map(serializeOption)
    .filter((option): option is Json => option !== null);
  if (options.length === 0) {
    console.warn(`Select ${node.id} has no options and was skipped.`);
    return null;
  }
  return { type: 3, ...selectBaseData(node), options };
};

const serializeUserSelect = (node: DiscordNode): Json => {
  const values = defaultValues(node, "user");
  return {
    type: 5,
    ...selectBaseData(node),
    ...(values.length > 0 ? { default_values: values } : {}),
  };
};

const serializeRoleSelect = (node: DiscordNode): Json => {
  const values = defaultValues(node, "role");
  return {
    type: 6,
    ...selectBaseData(node),
    ...(values.length > 0 ? { default_values: values } : {}),
  };
};

const serializeMentionableSelect = (node: DiscordNode): Json => {
  const values = [...defaultValues(node, "user"), ...defaultValues(node, "role")];
  return {
    type: 7,
    ...selectBaseData(node),
    ...(values.length > 0 ? { default_values: values } : {}),
  };
};

const serializeChannelSelect = (node: DiscordNode): Json => {
  const values = defaultValues(node, "channel");
  const channelTypes = arrayValue(node, "channelTypes");
  return {
    type: 8,
    ...selectBaseData(node),
    ...(values.length > 0 ? { default_values: values } : {}),
    ...(channelTypes ? { channel_types: channelTypes } : {}),
  };
};

const serializeSelectAny = (node: DiscordNode): Json | null => {
  switch (node.tag) {
    case "select":
      return serializeStringSelect(node);
    case "userSelect":
      return serializeUserSelect(node);
    case "roleSelect":
      return serializeRoleSelect(node);
    case "mentionableSelect":
      return serializeMentionableSelect(node);
    case "channelSelect":
      return serializeChannelSelect(node);
    default:
      return null;
  }
};

const serializeAction = (node: DiscordNode): Json | null => {
  switch (node.tag) {
    case "button":
      return serializeButton(node);
    case "linkButton":
      return serializeLinkButton(node);
    case "select":
    case "userSelect":
    case "roleSelect":
    case "mentionableSelect":
    case "channelSelect":
      return serializeSelectAny(node);
    default:
      return null;
  }
};

const serializeAccessory = (node: DiscordNode, emit: Emit): Json | null => {
  switch (node.tag) {
    case "button":
      return serializeButton(node);
    case "linkButton":
      return serializeLinkButton(node);
    case "thumbnail":
      return thumbnailItem(node, emit);
    default:
      return null;
  }
};

const serializeSection = (node: DiscordNode, emit: Emit): Json[] => {
  const textComponents = node.children
    .filter((child) => child.tag === "text")
    .map((child) => ({ type: 10, content: labelOf(child) || EMPTY_STRING }));
  const accessoryNode = node.children.find((child) => child.attrs.role === "accessory");
  const accessory = accessoryNode ? serializeAccessory(accessoryNode, emit) : null;
  if (!accessory) throw new Error(`Section ${node.id} has no accessory`);
  return [
    {
      type: 9,
      components:
        textComponents.length > 0 ? textComponents : [{ type: 10, content: EMPTY_STRING }],
      accessory,
    },
  ];
};

const actionSelectTags = new Set([
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
]);

const serializeActionRow = (node: DiscordNode): Json | null => {
  const selectCount = node.children.filter((child) => actionSelectTags.has(child.tag)).length;
  if (selectCount > 1 || (selectCount === 1 && node.children.length > 1)) {
    throw new Error(`Action row ${node.id} can contain one select menu and nothing else`);
  }
  const components = node.children
    .map(serializeAction)
    .filter((component): component is Json => component !== null);
  if (components.length === 0) return null;
  if (components.length > 5)
    throw new Error(`Action row ${node.id} can contain at most 5 components`);
  return { type: 1, components };
};

const serializeContainer = (node: DiscordNode, emit: Emit): Json | null => {
  const components = serializeTopLevelChildren(node.children, emit);
  if (components.length === 0) return null;
  const accentColor = stringValue(node, "accentColor");
  const spoiler = booleanValue(node, "spoiler");
  const color = accentColor === undefined ? undefined : resolveColor(accentColor);
  return {
    type: 17,
    components,
    ...(color === undefined ? {} : { accent_color: color }),
    ...(spoiler !== undefined ? { spoiler } : {}),
  };
};

const serializeFile = (node: DiscordNode, emit: Emit): Json | null => {
  const url = stringValue(node, "url");
  if (url) {
    const spoiler = booleanValue(node, "spoiler");
    return { type: 13, file: { url }, ...(spoiler === undefined ? {} : { spoiler }) };
  }
  const file = value(node, "file") as AttachmentData | undefined;
  if (file === undefined) {
    throw new Error(
      `File ${node.id} requires a url in the Worker profile; uploaded buffers are not supported`,
    );
  }
  if (emit.encoder === undefined) {
    throw new Error(
      `File ${node.id} uses an uploaded file, which the Worker profile does not support; use a URL`,
    );
  }
  const attachment = emit.encoder.file(file, stringValue(node, "name") ?? `${node.id}.bin`);
  emit.files.push(attachment);
  const spoiler = booleanValue(node, "spoiler");
  return {
    type: 13,
    file: { url: uploadedUrl(attachment) },
    ...(spoiler === undefined ? {} : { spoiler }),
  };
};

const serializeGallery = (node: DiscordNode, emit: Emit): Json | null => {
  for (const child of node.children) {
    if (child.tag !== "media" && child.tag !== "canvas") {
      throw new Error(`Gallery ${node.id} can contain only Media or Canvas, not <${child.tag}>`);
    }
  }
  const items = node.children
    .map((child) => (child.tag === "canvas" ? canvasItem(child, emit) : mediaItem(child, emit)))
    .filter((item): item is Json => item !== null);
  if (items.length === 0) return null;
  return { type: 12, items };
};

const actionOnlyTags = new Set([
  "button",
  "linkButton",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
]);
const galleryOnlyTags = new Set(["media", "canvas"]);
const modalOnlyTags = new Set([
  "label",
  "textInput",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
]);

const serializeTopLevelChildren = (nodes: ReadonlyArray<DiscordNode>, emit: Emit): Json[] => {
  const out: Json[] = [];
  for (const node of nodes) {
    switch (node.tag) {
      case "fragment":
        out.push(...serializeTopLevelChildren(node.children, emit));
        break;
      case "container": {
        const container = serializeContainer(node, emit);
        if (container) out.push(container);
        break;
      }
      case "text":
        out.push({ type: 10, content: labelOf(node) || EMPTY_STRING });
        break;
      case "separator": {
        const spacing = numberValue(node, "spacing");
        out.push({
          type: 14,
          divider: booleanValue(node, "divider") ?? true,
          ...(spacing === undefined ? {} : { spacing }),
        });
        break;
      }
      case "section":
        out.push(...serializeSection(node, emit));
        break;
      case "actionRow": {
        const row = serializeActionRow(node);
        if (row) out.push(row);
        break;
      }
      case "gallery": {
        const gallery = serializeGallery(node, emit);
        if (gallery) out.push(gallery);
        break;
      }
      case "thumbnail":
        throw new Error("thumbnail must be a Section accessory");
      case "file": {
        const file = serializeFile(node, emit);
        if (file) out.push(file);
        break;
      }
      case "modal":
        break;
      default:
        if (node.isText) break;
        if (actionOnlyTags.has(node.tag)) {
          throw new Error(`${node.tag} must be inside an ActionRow`);
        }
        if (galleryOnlyTags.has(node.tag)) {
          throw new Error(`${node.tag} must be inside a Gallery`);
        }
        if (modalOnlyTags.has(node.tag)) {
          throw new Error(`${node.tag} must be inside a Modal`);
        }
        out.push(...serializeTopLevelChildren(node.children, emit));
    }
  }
  return out;
};

export const serializeJsonMessage = (
  root: DiscordNode,
  encoder?: AttachmentEncoder,
): MessageSnapshot => {
  const emit: Emit = { files: [], encoder };
  return {
    components: messageComponents(serializeTopLevelChildren(root.children, emit)),
    files: emit.files,
  };
};

const groupOptions = (node: DiscordNode): Json[] =>
  node.children
    .filter((child) => child.tag === "option")
    .map((child) => ({
      value: stringValue(child, "value") ?? "",
      label: stringValue(child, "label") ?? labelOf(child),
      ...(stringValue(child, "description")
        ? { description: stringValue(child, "description") }
        : {}),
      default: booleanValue(child, "selected") ?? false,
    }));

const buildTextInput = (node: DiscordNode): Json => {
  const placeholder = stringValue(node, "placeholder");
  const minLength = numberValue(node, "minLength");
  const maxLength = numberValue(node, "maxLength");
  const text = stringValue(node, "value");
  return {
    type: 4,
    custom_id: inputCustomId(node),
    style: textInputStyle(node),
    required: booleanValue(node, "required") ?? false,
    ...(text ? { value: text } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(minLength === undefined ? {} : { min_length: minLength }),
    ...(maxLength === undefined ? {} : { max_length: maxLength }),
  };
};

const buildCheckbox = (node: DiscordNode): Json => ({
  type: 23,
  custom_id: inputCustomId(node),
  default: booleanValue(node, "default") ?? booleanValue(node, "defaultChecked") ?? false,
});

const requireGroupOptions = (node: DiscordNode): ReadonlyArray<Json> => {
  const options = groupOptions(node);
  if (options.length === 0) {
    throw new Error(`${node.tag} ${node.id} must contain at least one Option`);
  }
  if (options.length > 25) {
    throw new Error(`${node.tag} ${node.id} can contain at most 25 Options`);
  }
  return options;
};

const buildCheckboxGroup = (node: DiscordNode): Json => {
  const minValues = numberValue(node, "minValues");
  const maxValues = numberValue(node, "maxValues");
  const required = booleanValue(node, "required");
  return {
    type: 22,
    custom_id: inputCustomId(node),
    options: requireGroupOptions(node),
    ...(minValues === undefined ? {} : { min_values: minValues }),
    ...(maxValues === undefined ? {} : { max_values: maxValues }),
    ...(required === undefined ? {} : { required }),
  };
};

const buildRadioGroup = (node: DiscordNode): Json => {
  const required = booleanValue(node, "required");
  return {
    type: 21,
    custom_id: inputCustomId(node),
    options: requireGroupOptions(node),
    ...(required === undefined ? {} : { required }),
  };
};

const buildFileUpload = (node: DiscordNode): Json => {
  const minValues = numberValue(node, "minValues");
  const maxValues = numberValue(node, "maxValues");
  const required = booleanValue(node, "required");
  const fileTypes = arrayValue(node, "fileTypes");
  return {
    type: 19,
    custom_id: inputCustomId(node),
    ...(minValues === undefined ? {} : { min_values: minValues }),
    ...(maxValues === undefined ? {} : { max_values: maxValues }),
    ...(fileTypes ? { file_types: fileTypes } : {}),
    ...(required === undefined ? {} : { required }),
  };
};

const buildModalField = (node: DiscordNode): Json => {
  switch (node.tag) {
    case "textInput":
      return buildTextInput(node);
    case "select":
    case "userSelect":
    case "roleSelect":
    case "mentionableSelect":
    case "channelSelect": {
      const select = serializeSelectAny(node);
      if (!select) throw new Error(`Invalid select field ${node.id}`);
      return select;
    }
    case "checkbox":
      return buildCheckbox(node);
    case "checkboxGroup":
      return buildCheckboxGroup(node);
    case "radioGroup":
      return buildRadioGroup(node);
    case "fileUpload":
      return buildFileUpload(node);
    default:
      throw new Error(`Unsupported modal field ${node.tag}`);
  }
};

const buildLabel = (labelNode: DiscordNode, field: DiscordNode): Json => {
  const label = stringValue(labelNode, "label");
  if (!label) throw new Error(`Label ${labelNode.id} has no label text`);
  const description = stringValue(labelNode, "description");
  return {
    type: 18,
    label,
    ...(description ? { description } : {}),
    component: buildModalField(field),
  };
};

export interface ModalJson {
  readonly custom_id: string;
  readonly title: string;
  readonly components: ReadonlyArray<Json>;
}

export const buildJsonModal = (node: DiscordNode): ModalJson => {
  const components: Json[] = [];
  let labelCount = 0;
  for (const child of node.children) {
    if (child.tag === "text") {
      components.push({ type: 10, content: labelOf(child) || EMPTY_STRING });
      continue;
    }
    if (child.tag === "label") {
      if (++labelCount > 5) throw new Error(`Modal ${node.id} can contain at most 5 labels`);
      const fields = child.children.filter(isModalField);
      if (fields.length !== 1) {
        throw new Error(`Label ${child.id} must contain exactly one modal field`);
      }
      const field = fields[0];
      if (field) components.push(buildLabel(child, field));
      continue;
    }
    if (isModalField(child)) {
      throw new Error(`${child.tag} must be inside a Label, not directly in a Modal`);
    }
    throw new Error(`Unsupported modal child ${child.tag}; use Text or Label`);
  }
  if (components.length === 0) {
    throw new Error(`Modal ${node.id} must contain at least one component`);
  }
  return {
    custom_id: inputCustomId(node),
    title: stringValue(node, "title") ?? "Modal",
    components,
  };
};

/** Creates a wire. The default wire is URL-only for Worker safety. */
export const createJsonWire = (encoder?: AttachmentEncoder): DiscordWire => ({
  serializeMessage: (root) => serializeJsonMessage(root, encoder),
  buildModal: buildJsonModal,
  modalValues,
  collectModals,
});

/** The Worker serializer: plain Components V2 JSON, no Node-only rendering. */
export const jsonWire: DiscordWire = createJsonWire();
