import type {
  ActionsBlock,
  ActionsBlockElement,
  Button,
  ChannelsSelect,
  Checkboxes,
  ConfirmationDialog,
  ContextBlock,
  ContextBlockElement,
  ConversationsSelect,
  Datepicker,
  DividerBlock,
  ExternalSelect,
  HeaderBlock,
  ImageBlock,
  InputBlock,
  InputBlockElement,
  KnownBlock,
  ModalView,
  MrkdwnElement,
  MultiChannelsSelect,
  MultiConversationsSelect,
  MultiExternalSelect,
  MultiStaticSelect,
  MultiUsersSelect,
  Overflow,
  PlainTextElement,
  PlainTextInput,
  PlainTextOption,
  RadioButtons,
  SectionBlock,
  SectionBlockAccessory,
  StaticSelect,
  TextObject,
  Timepicker,
  UsersSelect,
} from "@slack/types";
import { Option, Schema } from "effect";
import {
  type BotNode,
  Reliability,
  booleanValue,
  numberValue,
  stringArrayValue,
  stringValue,
} from "@arona/core";
import type { ConfirmOptions } from "../types";

/** A Slack image element pointing at a public URL. */
interface UrlImageElement {
  readonly type: "image";
  readonly image_url: string;
  readonly alt_text: string;
}

const imageElement = (node: BotNode): UrlImageElement => {
  const url = stringValue(node, "url");
  const altText = stringValue(node, "altText");
  if (url === undefined || url.length === 0) throw new Error(`Image ${node.id} needs a url`);
  if (altText === undefined || altText.length === 0) {
    throw new Error(`Image ${node.id} needs altText`);
  }
  return { type: "image", image_url: url, alt_text: altText };
};

const textOf = (node: BotNode): string => node.textContent();

/** The `action_id` Slack sends back for an interactive element. */
export const actionIdOf = (node: BotNode): string =>
  stringValue(node, "actionId") ?? node.customId ?? node.id;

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

/* Confirm dialogs ---------------------------------------------------------- */

const ConfirmOptionsSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  text: Schema.String,
  confirm: Schema.optional(Schema.String),
  deny: Schema.optional(Schema.String),
  style: Schema.optional(Schema.Literals(["primary", "danger"])),
});

const confirmation = (node: BotNode): ConfirmOptions | undefined => {
  const value = node.props["confirm"];
  if (value === undefined) return undefined;
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(ConfirmOptionsSchema)(value));
  if (decoded === undefined) {
    throw new Error(
      `${node.tag} ${node.id} confirm must be { text, title?, confirm?, deny?, style? }`,
    );
  }
  if (decoded.text.trim().length === 0) {
    throw new Error(`${node.tag} ${node.id} confirm needs non-empty text`);
  }
  return decoded;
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

/* Options ------------------------------------------------------------------ */

const labelOf = (node: BotNode): string => {
  const text = textOf(node);
  const value = stringValue(node, "value");
  return text.length > 0 ? text : (value ?? "");
};

const serializeOption = (node: BotNode): PlainTextOption => {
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

const optionsOf = (
  node: BotNode,
  minimum: number,
  maximum: number,
): ReadonlyArray<PlainTextOption> => {
  const options = optionChildren(node).map(serializeOption);
  if (options.length < minimum) {
    throw new Error(
      `${node.tag} ${node.id} must contain at least ${minimum} Option${minimum === 1 ? "" : "s"}`,
    );
  }
  if (options.length > maximum) {
    throw new Error(`${node.tag} ${node.id} can contain at most ${maximum} Options`);
  }
  return options;
};

const optionByValue = (
  node: BotNode,
  options: ReadonlyArray<PlainTextOption>,
  value: string,
): PlainTextOption => {
  const found = options.find((option) => option.value === value);
  if (found === undefined) {
    throw new Error(`${node.tag} ${node.id} initial value "${value}" is not one of its Options`);
  }
  return found;
};

const initialOptions = (
  node: BotNode,
  options: ReadonlyArray<PlainTextOption>,
  values: ReadonlyArray<string> | undefined,
): ReadonlyArray<PlainTextOption> | undefined =>
  values === undefined ? undefined : values.map((value) => optionByValue(node, options, value));

/* Elements ----------------------------------------------------------------- */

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

interface SelectBase {
  readonly action_id: string;
  readonly placeholder?: PlainTextElement;
  readonly disabled?: true;
  readonly confirm?: ConfirmationDialog;
}

const selectBase = (node: BotNode): SelectBase => {
  const placeholder = stringValue(node, "placeholder");
  const confirm = confirmObject(node);
  return {
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(booleanValue(node, "disabled") === true ? { disabled: true } : {}),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const maxSelectedItems = (node: BotNode): { readonly max_selected_items?: number } => {
  const maximum = numberValue(node, "maxSelectedItems");
  if (maximum === undefined) return {};
  if (!Number.isInteger(maximum) || maximum < 1) {
    throw new Error(`${node.tag} ${node.id} maxSelectedItems must be a positive integer`);
  }
  return { max_selected_items: maximum };
};

const minQueryLength = (node: BotNode): { readonly min_query_length?: number } => {
  const minimum = numberValue(node, "minQueryLength");
  if (minimum === undefined) return {};
  if (!Number.isInteger(minimum) || minimum < 0) {
    throw new Error(`${node.tag} ${node.id} minQueryLength must be a non-negative integer`);
  }
  return { min_query_length: minimum };
};

const serializeStaticSelect = (node: BotNode): StaticSelect => {
  const options = optionsOf(node, 1, 100);
  const initialValue = stringValue(node, "initialValue");
  const initial =
    initialValue === undefined ? undefined : optionByValue(node, options, initialValue);
  return {
    type: "static_select",
    ...selectBase(node),
    options: [...options],
    ...(initial === undefined ? {} : { initial_option: initial }),
  };
};

const serializeMultiSelect = (node: BotNode): MultiStaticSelect => {
  const options = optionsOf(node, 1, 100);
  const initial = initialOptions(node, options, stringArrayValue(node, "initialValues"));
  return {
    type: "multi_static_select",
    ...selectBase(node),
    ...maxSelectedItems(node),
    options: [...options],
    ...(initial === undefined || initial.length === 0 ? {} : { initial_options: [...initial] }),
  };
};

const serializeExternalSelect = (node: BotNode): ExternalSelect => ({
  type: "external_select",
  ...selectBase(node),
  ...minQueryLength(node),
});

const serializeMultiExternalSelect = (node: BotNode): MultiExternalSelect => ({
  type: "multi_external_select",
  ...selectBase(node),
  ...minQueryLength(node),
  ...maxSelectedItems(node),
});

const serializeUsersSelect = (node: BotNode): UsersSelect => {
  const initialUser = stringValue(node, "initialUser");
  return {
    type: "users_select",
    ...selectBase(node),
    ...(initialUser === undefined ? {} : { initial_user: initialUser }),
  };
};

const serializeMultiUsersSelect = (node: BotNode): MultiUsersSelect => {
  const initialUsers = stringArrayValue(node, "initialUsers");
  return {
    type: "multi_users_select",
    ...selectBase(node),
    ...maxSelectedItems(node),
    ...(initialUsers === undefined || initialUsers.length === 0
      ? {}
      : { initial_users: [...initialUsers] }),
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

const serializeMultiChannelsSelect = (node: BotNode): MultiChannelsSelect => {
  const initialChannels = stringArrayValue(node, "initialChannels");
  return {
    type: "multi_channels_select",
    ...selectBase(node),
    ...maxSelectedItems(node),
    ...(initialChannels === undefined || initialChannels.length === 0
      ? {}
      : { initial_channels: [...initialChannels] }),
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

const serializeMultiConversationsSelect = (node: BotNode): MultiConversationsSelect => {
  const initialConversations = stringArrayValue(node, "initialConversations");
  return {
    type: "multi_conversations_select",
    ...selectBase(node),
    ...maxSelectedItems(node),
    ...(initialConversations === undefined || initialConversations.length === 0
      ? {}
      : { initial_conversations: [...initialConversations] }),
  };
};

const serializeOverflow = (node: BotNode): Overflow => {
  const options = optionsOf(node, 1, 5);
  const confirm = confirmObject(node);
  return {
    type: "overflow",
    action_id: actionIdOf(node),
    options: [...options],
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

const serializeRadioGroup = (node: BotNode): RadioButtons => {
  const options = optionsOf(node, 1, 10);
  const initialValue = stringValue(node, "initialValue");
  const initial =
    initialValue === undefined ? undefined : optionByValue(node, options, initialValue);
  const confirm = confirmObject(node);
  return {
    type: "radio_buttons",
    action_id: actionIdOf(node),
    options: [...options],
    ...(initial === undefined ? {} : { initial_option: initial }),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const serializeCheckboxGroup = (node: BotNode): Checkboxes => {
  const options = optionsOf(node, 1, 10);
  const initial = initialOptions(node, options, stringArrayValue(node, "initialValues"));
  const confirm = confirmObject(node);
  return {
    type: "checkboxes",
    action_id: actionIdOf(node),
    options: [...options],
    ...(initial === undefined || initial.length === 0 ? {} : { initial_options: [...initial] }),
    ...(confirm === undefined ? {} : { confirm }),
  };
};

const elementSerializers: Readonly<Record<string, (node: BotNode) => ActionsBlockElement>> = {
  button: serializeButton,
  overflow: serializeOverflow,
  select: serializeStaticSelect,
  multiSelect: serializeMultiSelect,
  externalSelect: serializeExternalSelect,
  multiExternalSelect: serializeMultiExternalSelect,
  usersSelect: serializeUsersSelect,
  multiUsersSelect: serializeMultiUsersSelect,
  channelsSelect: serializeChannelsSelect,
  multiChannelsSelect: serializeMultiChannelsSelect,
  conversationsSelect: serializeConversationsSelect,
  multiConversationsSelect: serializeMultiConversationsSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
  radioGroup: serializeRadioGroup,
  checkboxGroup: serializeCheckboxGroup,
};

const elementList = "Button, Overflow, Select, DatePicker, TimePicker, RadioGroup or CheckboxGroup";

const serializeElement = (node: BotNode): ActionsBlockElement => {
  const serializer = elementSerializers[node.tag];
  if (serializer === undefined) {
    throw new Error(`${node.tag} is not a Slack block element; use a ${elementList}`);
  }
  return serializer(node);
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
  externalSelect: serializeExternalSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
  image: imageElement,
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
    throw new Error(`Actions ${node.id} must contain at least one element (${elementList})`);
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

/* Slack blocks ------------------------------------------------------------- */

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
    else if (child.tag === "image") elements.push(imageElement(child));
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
  const element = imageElement(node);
  const title = stringValue(node, "title");
  return {
    type: "image",
    block_id: node.id,
    image_url: element.image_url,
    alt_text: element.alt_text,
    ...(title === undefined ? {} : { title: plainText(title) }),
  };
};

/* Inputs ------------------------------------------------------------------- */

const serializeTextInput = (node: BotNode): PlainTextInput => {
  const placeholder = stringValue(node, "placeholder");
  const initialValue = stringValue(node, "initialValue");
  const minLength = numberValue(node, "minLength");
  const maxLength = numberValue(node, "maxLength");
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    throw new Error(
      `TextInput ${node.id} minLength ${minLength} is greater than maxLength ${maxLength}`,
    );
  }
  return {
    type: "plain_text_input",
    action_id: actionIdOf(node),
    ...(placeholder === undefined ? {} : { placeholder: plainText(placeholder) }),
    ...(initialValue === undefined ? {} : { initial_value: initialValue }),
    ...(booleanValue(node, "multiline") === true ? { multiline: true } : {}),
    ...(minLength === undefined ? {} : { min_length: minLength }),
    ...(maxLength === undefined ? {} : { max_length: maxLength }),
  };
};

const inputElementSerializers: Readonly<Record<string, (node: BotNode) => InputBlockElement>> = {
  textInput: serializeTextInput,
  select: serializeStaticSelect,
  multiSelect: serializeMultiSelect,
  externalSelect: serializeExternalSelect,
  multiExternalSelect: serializeMultiExternalSelect,
  usersSelect: serializeUsersSelect,
  multiUsersSelect: serializeMultiUsersSelect,
  channelsSelect: serializeChannelsSelect,
  multiChannelsSelect: serializeMultiChannelsSelect,
  conversationsSelect: serializeConversationsSelect,
  multiConversationsSelect: serializeMultiConversationsSelect,
  datepicker: serializeDatepicker,
  timepicker: serializeTimepicker,
  radioGroup: serializeRadioGroup,
  checkboxGroup: serializeCheckboxGroup,
};

const serializeInput = (node: BotNode): InputBlock => {
  const label = stringValue(node, "label");
  if (label === undefined || label.length === 0) {
    throw new Error(`Input ${node.id} needs a label`);
  }
  const elements = node.children.filter((child) => !child.isText);
  if (elements.length !== 1) {
    throw new Error(
      `Input ${node.id} must contain exactly one input element, found ${elements.length}`,
    );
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

/* Blocks ------------------------------------------------------------------- */

/** Serializes a rendered Slack tree into Block Kit blocks. */
export const serializeBlocks = (root: BotNode): ReadonlyArray<KnownBlock> =>
  Reliability.assertRenderBudget("slack", root.children.flatMap(serializeChild));

const invalidSectionChild = (child: BotNode): never => {
  throw new Error(`${child.tag} must be inside a Section, not a ${child.parent?.tag ?? "root"}`);
};

const insideOnly =
  (tag: string, locations: string) =>
  (child: BotNode): never => {
    throw new Error(
      `${child.tag} must be inside ${locations}, not a ${child.parent?.tag ?? "root"} (${tag})`,
    );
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
  button: insideOnly("button", "Actions or a Section accessory"),
  overflow: insideOnly("overflow", "Actions or a Section accessory"),
  select: insideOnly("select", "Actions, a Section accessory or an Input"),
  multiSelect: insideOnly("multiSelect", "Actions, a Section accessory or an Input"),
  externalSelect: insideOnly("externalSelect", "Actions, a Section accessory or an Input"),
  multiExternalSelect: insideOnly(
    "multiExternalSelect",
    "Actions, a Section accessory or an Input",
  ),
  usersSelect: insideOnly("usersSelect", "Actions, a Section accessory or an Input"),
  multiUsersSelect: insideOnly("multiUsersSelect", "Actions, a Section accessory or an Input"),
  channelsSelect: insideOnly("channelsSelect", "Actions, a Section accessory or an Input"),
  multiChannelsSelect: insideOnly(
    "multiChannelsSelect",
    "Actions, a Section accessory or an Input",
  ),
  conversationsSelect: insideOnly(
    "conversationsSelect",
    "Actions, a Section accessory or an Input",
  ),
  multiConversationsSelect: insideOnly(
    "multiConversationsSelect",
    "Actions, a Section accessory or an Input",
  ),
  datepicker: insideOnly("datepicker", "Actions, a Section accessory or an Input"),
  timepicker: insideOnly("timepicker", "Actions, a Section accessory or an Input"),
  radioGroup: insideOnly("radioGroup", "Actions or an Input"),
  checkboxGroup: insideOnly("checkboxGroup", "Actions or an Input"),
  textInput: insideOnly("textInput", "an Input"),
  option: insideOnly("option", "a Select, MultiSelect, Overflow, RadioGroup or CheckboxGroup"),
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
