import type {
  ActionsBlock,
  ActionsBlockElement,
  Button,
  ConfirmationDialog,
  ContextBlock,
  ContextBlockElement,
  Datepicker,
  DividerBlock,
  HeaderBlock,
  ImageBlock,
  InputBlock,
  InputBlockElement,
  KnownBlock,
  MrkdwnElement,
  Overflow,
  PlainTextElement,
  PlainTextInput,
  SectionBlock,
  SectionBlockAccessory,
  StaticSelect,
  TextObject,
  Timepicker,
  ModalView,
  ConversationsSelect,
  ChannelsSelect,
  UsersSelect,
} from "@slack/types";
import { Predicate } from "effect";
import { type BotNode, booleanValue, nodeValue, stringValue } from "@arona/core";
import type { ConfirmOptions } from "../types";

/** A Slack image element pointing at a public URL. */
interface UrlImageElement {
  readonly type: "image";
  readonly image_url: string;
  readonly alt_text: string;
}

const textOf = (node: BotNode): string => node.textContent();

/** The `action_id` Slack sends back for a button or input. */
export const actionIdOf = (node: BotNode): string => {
  const explicit = stringValue(node, "actionId");
  if (explicit !== undefined) return explicit;
  return node.customId ?? node.id;
};

const plainText = (text: string): PlainTextElement => ({
  type: "plain_text",
  text,
  emoji: true,
});

const mrkdwn = (text: string): MrkdwnElement => ({
  type: "mrkdwn",
  text,
});

const textElement = (node: BotNode): PlainTextElement => ({
  ...plainText(textOf(node)),
  ...(booleanValue(node, "emoji") === false ? { emoji: false } : {}),
});

const markdownElement = (node: BotNode): MrkdwnElement => mrkdwn(textOf(node));

const isConfirmOptions = (value: unknown): value is ConfirmOptions =>
  Predicate.isObject(value) &&
  Predicate.isString(value["text"]) &&
  (value["title"] === undefined || Predicate.isString(value["title"])) &&
  (value["confirm"] === undefined || Predicate.isString(value["confirm"])) &&
  (value["deny"] === undefined || Predicate.isString(value["deny"])) &&
  (value["style"] === undefined || value["style"] === "primary" || value["style"] === "danger");

const confirmation = (node: BotNode): ConfirmOptions | undefined => {
  const value = nodeValue(node, "confirm");
  if (value === undefined) return undefined;
  if (!isConfirmOptions(value) || value.text.trim().length === 0) {
    throw new Error(`${node.tag} ${node.id} confirm needs non-empty text`);
  }
  if (value.style !== undefined && value.style !== "primary" && value.style !== "danger") {
    throw new Error(`${node.tag} ${node.id} confirm style must be primary or danger`);
  }
  return value;
};

const confirmObject = (node: BotNode): ConfirmationDialog | undefined => {
  const options = confirmation(node);
  if (options === undefined) return undefined;
  return {
    ...(options.title === undefined ? {} : { title: plainText(options.title) }),
    text: plainText(options.text),
    confirm: plainText(options.confirm ?? "Confirm"),
    deny: plainText(options.deny ?? "Cancel"),
    ...(options.style === undefined ? {} : { style: options.style }),
  };
};

const labelOf = (node: BotNode): string => {
  const text = textOf(node);
  const value = stringValue(node, "value");
  return text.length > 0 ? text : (value ?? "");
};

const serializeOption = (
  node: BotNode,
): { text: PlainTextElement; value: string; description?: PlainTextElement } => {
  const value = stringValue(node, "value");
  if (value === undefined || value.length === 0) {
    throw new Error(`Option ${node.id} needs a value`);
  }
  const text = labelOf(node);
  if (text.length === 0) {
    throw new Error(`Option ${node.id} needs a label`);
  }
  const description = stringValue(node, "description");
  return {
    text: plainText(text),
    value,
    ...(description === undefined ? {} : { description: plainText(description) }),
  };
};

const optionChildren = (node: BotNode): ReadonlyArray<BotNode> => {
  const options = node.children.filter((child) => !child.isText);
  const invalid = options.find((child) => child.tag !== "option");
  if (invalid !== undefined) {
    throw new Error(`${node.tag} ${node.id} can only contain Options, not ${invalid.tag}`);
  }
  return options;
};

const serializeButton = (node: BotNode): Button => {
  const text = textOf(node);
  if (!text) {
    throw new Error(`Button ${node.id} must contain text`);
  }

  const actionId = actionIdOf(node);
  const style = stringValue(node, "style");
  const url = stringValue(node, "url");
  const value = stringValue(node, "value");
  const disabled = booleanValue(node, "disabled");
  const confirm = confirmObject(node);

  return {
    type: "button",
    text: plainText(text),
    action_id: actionId,
    ...(style === "primary" || style === "danger" ? { style } : {}),
    ...(url ? { url } : {}),
    ...(value ? { value } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const selectBase = (node: BotNode) => {
  const placeholder = stringValue(node, "placeholder");
  const confirm = confirmObject(node);
  return {
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(booleanValue(node, "disabled") === true ? { disabled: true } : {}),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const serializeStaticSelect = (node: BotNode): StaticSelect => {
  const options = optionChildren(node).map(serializeOption);
  if (options.length === 0) {
    throw new Error(`Select ${node.id} must contain at least one Option`);
  }
  if (options.length > 100) {
    throw new Error(`Select ${node.id} can contain at most 100 Options`);
  }
  const initialValue = stringValue(node, "initialValue");
  const initial =
    initialValue === undefined
      ? undefined
      : options.find((option) => option.value === initialValue);
  if (initialValue !== undefined && initial === undefined) {
    throw new Error(`Select ${node.id} initial value "${initialValue}" is not one of its Options`);
  }
  return {
    type: "static_select",
    ...selectBase(node),
    options,
    ...(initial === undefined ? {} : { initial_option: initial }),
  };
};

const serializeUsersSelect = (node: BotNode): UsersSelect => {
  const initialUser = stringValue(node, "initialUser");
  return {
    type: "users_select",
    ...selectBase(node),
    ...(initialUser === undefined ? {} : { initial_user: initialUser }),
  };
};

const serializeChannelsSelect = (node: BotNode): ChannelsSelect => {
  const initialChannel = stringValue(node, "initialChannel");
  return {
    type: "channels_select",
    ...selectBase(node),
    ...(initialChannel === undefined ? {} : { initial_channel: initialChannel }),
  };
};

const serializeConversationsSelect = (node: BotNode): ConversationsSelect => {
  const initialConversation = stringValue(node, "initialConversation");
  return {
    type: "conversations_select",
    ...selectBase(node),
    ...(initialConversation === undefined ? {} : { initial_conversation: initialConversation }),
  };
};

const serializeOverflow = (node: BotNode): Overflow => {
  const options = optionChildren(node).map(serializeOption);
  if (options.length === 0) {
    throw new Error(`Overflow ${node.id} must contain at least one Option`);
  }
  if (options.length > 5) {
    throw new Error(`Overflow ${node.id} can contain at most 5 Options`);
  }
  const confirm = confirmObject(node);
  return {
    type: "overflow",
    action_id: actionIdOf(node),
    options,
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const serializeDatepicker = (node: BotNode): Datepicker => {
  const placeholder = stringValue(node, "placeholder");
  const initialDate = stringValue(node, "initialDate");
  const confirm = confirmObject(node);
  return {
    type: "datepicker",
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(initialDate === undefined ? {} : { initial_date: initialDate }),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const serializeTimepicker = (node: BotNode): Timepicker => {
  const placeholder = stringValue(node, "placeholder");
  const initialTime = stringValue(node, "initialTime");
  const timezone = stringValue(node, "timezone");
  const confirm = confirmObject(node);
  return {
    type: "timepicker",
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(initialTime === undefined ? {} : { initial_time: initialTime }),
    ...(timezone === undefined ? {} : { timezone }),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const elementSerializers: Readonly<Record<string, (node: BotNode) => ActionsBlockElement>> = {
  button: serializeButton,
  overflow: serializeOverflow,
  select: serializeStaticSelect,
  usersSelect: serializeUsersSelect,
  channelsSelect: serializeChannelsSelect,
  conversationsSelect: serializeConversationsSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
};

const serializeElement = (node: BotNode): ActionsBlockElement => {
  const serializer = elementSerializers[node.tag];
  if (serializer === undefined) {
    throw new Error(
      `${node.tag} is not a Slack block element; use a Button, Overflow, Select, DatePicker or TimePicker`,
    );
  }
  return serializer(node);
};

const serializeImageElement = (node: BotNode): UrlImageElement => {
  const url = stringValue(node, "url");
  const altText = stringValue(node, "altText");
  if (url === undefined || url.length === 0) throw new Error(`Image ${node.id} needs a url`);
  if (altText === undefined || altText.length === 0) {
    throw new Error(`Image ${node.id} needs altText`);
  }
  return { type: "image", image_url: url, alt_text: altText };
};

const sectionAccessorySerializers: Readonly<
  Record<string, (node: BotNode) => SectionBlockAccessory>
> = {
  button: serializeButton,
  overflow: serializeOverflow,
  select: serializeStaticSelect,
  usersSelect: serializeUsersSelect,
  channelsSelect: serializeChannelsSelect,
  conversationsSelect: serializeConversationsSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
  image: serializeImageElement,
};

const serializeSectionAccessory = (node: BotNode): SectionBlockAccessory => {
  const serializer = sectionAccessorySerializers[node.tag];
  if (serializer === undefined) {
    throw new Error(
      `Section ${node.parent?.id ?? ""} accessory must be a Button, Overflow, Select, DatePicker, TimePicker or Image`,
    );
  }
  return serializer(node);
};

const serializeSection = (node: BotNode): SectionBlock => {
  const textNodes = node.children.filter(
    (child) => child.tag === "text" || child.tag === "markdown",
  );
  if (textNodes.length === 0) {
    throw new Error(`Section ${node.id} must contain a Text or Markdown child`);
  }
  if (textNodes.length > 1) {
    throw new Error(`Section ${node.id} can contain only one Text or Markdown child`);
  }
  const textNode = textNodes[0]!;

  const text: TextObject =
    textNode.tag === "markdown" ? markdownElement(textNode) : textElement(textNode);
  const accessoryNodes = node.children.filter((child) => child.attrs.role === "accessory");
  if (accessoryNodes.length > 1) {
    throw new Error(`Section ${node.id} can contain only one accessory`);
  }
  const accessoryNode = accessoryNodes[0];
  const accessory = accessoryNode ? serializeSectionAccessory(accessoryNode) : null;

  return {
    type: "section",
    block_id: node.id,
    text,
    ...(accessory ? { accessory } : {}),
  };
};

const serializeActions = (node: BotNode): ActionsBlock => {
  const elements = node.children.filter((child) => !child.isText).map(serializeElement);

  if (elements.length === 0) {
    throw new Error(
      `Actions ${node.id} must contain at least one element (Button, Overflow, Select, DatePicker or TimePicker)`,
    );
  }
  if (elements.length > 25) {
    throw new Error(`Actions ${node.id} can contain at most 25 elements`);
  }

  return {
    type: "actions",
    block_id: node.id,
    elements,
  };
};

const serializeDivider = (node: BotNode): DividerBlock => ({
  type: "divider",
  block_id: node.id,
});

const serializeHeader = (node: BotNode): HeaderBlock => {
  const text = textOf(node);
  if (text.length === 0) throw new Error(`Header ${node.id} must contain text`);
  if (text.length > 150) {
    throw new Error(`Header ${node.id} text is ${text.length} characters; the limit is 150`);
  }
  return { type: "header", block_id: node.id, text: plainText(text) };
};

const serializeContext = (node: BotNode): ContextBlock => {
  const elements: Array<ContextBlockElement> = [];
  for (const child of node.children) {
    if (child.isText) continue;
    if (child.tag === "text") elements.push(textElement(child));
    else if (child.tag === "markdown") elements.push(markdownElement(child));
    else if (child.tag === "image") elements.push(serializeImageElement(child));
    else {
      throw new Error(
        `Context ${node.id} can only contain Text, Markdown or Image, not ${child.tag}`,
      );
    }
  }
  if (elements.length === 0) {
    throw new Error(`Context ${node.id} must contain at least one element`);
  }
  if (elements.length > 10) {
    throw new Error(`Context ${node.id} can contain at most 10 elements`);
  }
  return { type: "context", block_id: node.id, elements };
};

const serializeImage = (node: BotNode): ImageBlock => {
  const element = serializeImageElement(node);
  const title = stringValue(node, "title");
  return {
    type: "image",
    block_id: node.id,
    image_url: element.image_url,
    alt_text: element.alt_text,
    ...(title === undefined ? {} : { title: plainText(title) }),
  };
};

const inputElementSerializers: Readonly<Record<string, (node: BotNode) => InputBlockElement>> = {
  textInput: (node) => serializeTextInput(node),
  select: serializeStaticSelect,
  usersSelect: serializeUsersSelect,
  channelsSelect: serializeChannelsSelect,
  conversationsSelect: serializeConversationsSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
};

const serializeTextInput = (node: BotNode): PlainTextInput => {
  const placeholder = stringValue(node, "placeholder");
  const initialValue = stringValue(node, "initialValue");
  return {
    type: "plain_text_input",
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(initialValue === undefined ? {} : { initial_value: initialValue }),
    ...(booleanValue(node, "multiline") === true ? { multiline: true } : {}),
    ...(node.props.minLength === undefined ? {} : { min_length: Number(node.props.minLength) }),
    ...(node.props.maxLength === undefined ? {} : { max_length: Number(node.props.maxLength) }),
  };
};

const serializeInput = (node: BotNode): InputBlock => {
  const label = stringValue(node, "label");
  if (label === undefined || label.length === 0) {
    throw new Error(`Input ${node.id} needs a label`);
  }
  const elements = node.children.filter((child) => !child.isText);
  if (elements.length !== 1) {
    throw new Error(`Input ${node.id} must contain exactly one input element`);
  }
  const elementNode = elements[0]!;
  const serializeInputElement = inputElementSerializers[elementNode.tag];
  if (serializeInputElement === undefined) {
    throw new Error(`Input ${node.id} cannot contain ${elementNode.tag}`);
  }
  const element = serializeInputElement(elementNode);
  const hint = stringValue(node, "hint");
  const optional = booleanValue(node, "optional");

  return {
    type: "input",
    block_id: node.id,
    label: plainText(label),
    element,
    ...(hint === undefined ? {} : { hint: plainText(hint) }),
    ...(optional === true ? { optional: true } : {}),
  };
};

/** Serializes a rendered Slack tree into Block Kit blocks. */
export const serializeBlocks = (root: BotNode): ReadonlyArray<KnownBlock> =>
  root.children.flatMap(serializeChild);

const invalidSectionChild = (child: BotNode): never => {
  throw new Error(`${child.tag} must be inside a Section, not a ${child.parent?.tag ?? "root"}`);
};

const childSerializers: Readonly<Record<string, (child: BotNode) => ReadonlyArray<KnownBlock>>> = {
  blocks: (child) => child.children.flatMap(serializeChild),
  section: (child) => [serializeSection(child)],
  actions: (child) => [serializeActions(child)],
  divider: (child) => [serializeDivider(child)],
  header: (child) => [serializeHeader(child)],
  context: (child) => [serializeContext(child)],
  image: (child) => [serializeImage(child)],
  input: (child) => [serializeInput(child)],
  text: invalidSectionChild,
  markdown: invalidSectionChild,
  button: () => {
    throw new Error("button must be inside Actions or a Section accessory");
  },
  overflow: () => {
    throw new Error("overflow must be inside Actions or a Section accessory");
  },
  select: () => {
    throw new Error("select must be inside Actions, a Section accessory or an Input");
  },
  usersSelect: () => {
    throw new Error("usersSelect must be inside Actions, a Section accessory or an Input");
  },
  channelsSelect: () => {
    throw new Error("channelsSelect must be inside Actions, a Section accessory or an Input");
  },
  conversationsSelect: () => {
    throw new Error("conversationsSelect must be inside Actions, a Section accessory or an Input");
  },
  datepicker: () => {
    throw new Error("datepicker must be inside Actions, a Section accessory or an Input");
  },
  timepicker: () => {
    throw new Error("timepicker must be inside Actions, a Section accessory or an Input");
  },
  textInput: () => {
    throw new Error("textInput must be inside an Input");
  },
  option: () => {
    throw new Error("option must be inside a Select or Overflow");
  },
  modal: () => [],
};

const serializeChild = (child: BotNode): ReadonlyArray<KnownBlock> => {
  const serializer = childSerializers[child.tag];
  if (serializer !== undefined) return serializer(child);
  if (child.isText) return [];
  throw new Error(`Unsupported Slack block: ${child.tag}`);
};

/** Serializes a rendered Slack `Modal` into a modal view. */
export const serializeModalView = (node: BotNode): ModalView => {
  const title = stringValue(node, "title");
  if (title === undefined || title.length === 0) {
    throw new Error(`Modal ${node.id} needs a title`);
  }
  if (title.length > 24) {
    throw new Error(`Modal ${node.id} title is ${title.length} characters; the limit is 24`);
  }
  const blocks = node.children.flatMap(serializeChild);
  const hasInput = blocks.some((block) => block.type === "input");
  const submit = stringValue(node, "submit");
  const close = stringValue(node, "close");
  const privateMetadata = stringValue(node, "privateMetadata");
  const callbackId = actionIdOf(node);

  return {
    type: "modal",
    title: plainText(title),
    callback_id: callbackId,
    blocks,
    ...(submit === undefined && !hasInput ? {} : { submit: plainText(submit ?? "Submit") }),
    ...(close === undefined ? {} : { close: plainText(close) }),
    ...(privateMetadata === undefined ? {} : { private_metadata: privateMetadata }),
    ...(booleanValue(node, "notifyOnClose") === true ? { notify_on_close: true } : {}),
    ...(booleanValue(node, "clearOnClose") === true ? { clear_on_close: true } : {}),
  };
};
