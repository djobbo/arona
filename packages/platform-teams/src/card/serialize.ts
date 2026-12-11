import {
  booleanValue,
  fingerprintNodes,
  type BotNode,
  stringValue,
} from "@arona/core";
import {
  ADAPTIVE_CARD_SCHEMA_URL,
  ADAPTIVE_CARD_VERSION,
  type AdaptiveCard,
  type CardAction,
  type CardElement,
  type ExecuteAction,
  type Fact,
  type FactSet,
  type Image,
  type InputDate,
  type InputNumber,
  type InputText,
  type InputTime,
  type InputToggle,
  type OpenUrlAction,
  type TextBlock,
} from "./schema";

/** The result of serializing one rendered tree into an Adaptive Card. */
export interface CardSerialization {
  /** The card Teams receives. */
  readonly card: AdaptiveCard;
  /**
   * A deterministic identity for the rendered tree.
   *
   * Teams activities do not carry a card id, so Arona keeps this on the
   * snapshot. It is stable for the same tree and changes when the tree does.
   */
  readonly cardId: string;
  /** Tags that could not be represented, in document order. */
  readonly unsupported: ReadonlyArray<string>;
}

/** The action id Teams sends back for one button. */
export const actionIdOf = (node: BotNode): string =>
  stringValue(node, "actionId") ?? node.customId ?? node.id;

interface CardBuilder {
  readonly body: Array<CardElement>;
  readonly actions: Array<CardAction>;
  readonly unsupported: Array<string>;
}

const builder = (): CardBuilder => ({ body: [], actions: [], unsupported: [] });

const textBlockOf = (node: BotNode): TextBlock => ({
  type: "TextBlock",
  id: node.id,
  text: node.textContent(),
  wrap: true,
});

const factOf = (node: BotNode): Fact => ({
  title: stringValue(node, "title") ?? "",
  value: node.textContent(),
});

const factSetOf = (node: BotNode, target: CardBuilder): FactSet | undefined => {
  const facts: Array<Fact> = [];
  for (const child of node.children) {
    if (child.tag !== "fact") {
      target.unsupported.push(child.tag);
      continue;
    }
    facts.push(factOf(child));
  }
  if (facts.length === 0) {
    target.unsupported.push("empty factSet");
    return undefined;
  }
  return { type: "FactSet", id: node.id, facts };
};

const imageSizeOf = (value: string | undefined): Image["size"] => {
  switch (value) {
    case "Auto":
    case "Stretch":
    case "Small":
    case "Medium":
    case "Large":
      return value;
    default:
      return undefined;
  }
};

const imageOf = (node: BotNode, target: CardBuilder): Image | undefined => {
  const url = stringValue(node, "url");
  if (url === undefined || url.length === 0) {
    target.unsupported.push("image without url");
    return undefined;
  }
  const altText = stringValue(node, "altText");
  const size = imageSizeOf(stringValue(node, "size"));
  return {
    type: "Image",
    id: node.id,
    url,
    ...(altText === undefined ? {} : { altText }),
    ...(size === undefined ? {} : { size }),
  };
};

const inputIdOf = (node: BotNode): string => stringValue(node, "inputId") ?? node.id;

const commonInput = (
  node: BotNode,
): {
  readonly id: string;
  readonly label: string | undefined;
  readonly isRequired: boolean | undefined;
} => ({
  id: inputIdOf(node),
  label: stringValue(node, "label"),
  isRequired: booleanValue(node, "isRequired"),
});

const textInputOf = (node: BotNode): InputText => {
  const common = commonInput(node);
  const placeholder = stringValue(node, "placeholder");
  const isMultiline = booleanValue(node, "multiline");
  return {
    type: "Input.Text",
    id: common.id,
    ...(common.label === undefined ? {} : { label: common.label }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(isMultiline === undefined ? {} : { isMultiline }),
    ...(common.isRequired === undefined ? {} : { isRequired: common.isRequired }),
  };
};

const numberInputOf = (node: BotNode): InputNumber => {
  const common = commonInput(node);
  const placeholder = stringValue(node, "placeholder");
  return {
    type: "Input.Number",
    id: common.id,
    ...(common.label === undefined ? {} : { label: common.label }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(common.isRequired === undefined ? {} : { isRequired: common.isRequired }),
  };
};

const dateInputOf = (node: BotNode): InputDate => {
  const common = commonInput(node);
  return {
    type: "Input.Date",
    id: common.id,
    ...(common.label === undefined ? {} : { label: common.label }),
    ...(common.isRequired === undefined ? {} : { isRequired: common.isRequired }),
  };
};

const timeInputOf = (node: BotNode): InputTime => {
  const common = commonInput(node);
  return {
    type: "Input.Time",
    id: common.id,
    ...(common.label === undefined ? {} : { label: common.label }),
    ...(common.isRequired === undefined ? {} : { isRequired: common.isRequired }),
  };
};

const toggleInputOf = (node: BotNode): InputToggle => {
  const common = commonInput(node);
  return {
    type: "Input.Toggle",
    id: common.id,
    ...(common.label === undefined ? {} : { title: common.label }),
    ...(common.isRequired === undefined ? {} : { isRequired: common.isRequired }),
  };
};

const inputOf = (node: BotNode): CardElement => {
  switch (stringValue(node, "kind")) {
    case "number":
      return numberInputOf(node);
    case "date":
      return dateInputOf(node);
    case "time":
      return timeInputOf(node);
    case "toggle":
      return toggleInputOf(node);
    default:
      return textInputOf(node);
  }
};

const openUrlOf = (node: BotNode, title: string, actionId: string): OpenUrlAction => {
  const url = stringValue(node, "url") ?? "";
  const disabled = booleanValue(node, "disabled");
  return {
    type: "Action.OpenUrl",
    id: actionId,
    title,
    url,
    ...(disabled === true ? { isEnabled: false } : {}),
  };
};

const executeOf = (node: BotNode, actionId: string, title: string): ExecuteAction => {
  const disabled = booleanValue(node, "disabled");
  return {
    type: "Action.Execute",
    id: actionId,
    title,
    verb: actionId,
    // Teams merges input values into `data`; keeping the action id here makes
    // the invoke routable even when a receiver drops the action id.
    data: { actionId },
    ...(disabled === true ? { isEnabled: false } : {}),
  };
};

const actionOf = (node: BotNode, target: CardBuilder): CardAction | undefined => {
  if (node.tag !== "submit") {
    target.unsupported.push(node.tag);
    return undefined;
  }
  const title = node.textContent().trim();
  if (title.length === 0) {
    target.unsupported.push("submit without title");
    return undefined;
  }
  const actionId = actionIdOf(node);
  return stringValue(node, "url") === undefined
    ? executeOf(node, actionId, title)
    : openUrlOf(node, title, actionId);
};

const appendNode = (node: BotNode, target: CardBuilder): void => {
  switch (node.tag) {
    case "card":
      for (const child of node.children) appendNode(child, target);
      return;
    case "actions":
      for (const child of node.children) {
        const action = actionOf(child, target);
        if (action !== undefined) target.actions.push(action);
      }
      return;
    case "text":
      target.body.push(textBlockOf(node));
      return;
    case "factSet": {
      const factSet = factSetOf(node, target);
      if (factSet !== undefined) target.body.push(factSet);
      return;
    }
    case "image": {
      const image = imageOf(node, target);
      if (image !== undefined) target.body.push(image);
      return;
    }
    case "input":
      target.body.push(inputOf(node));
      return;
    case "submit":
      target.unsupported.push("submit outside actions");
      return;
    case "fact":
      target.unsupported.push("fact outside factSet");
      return;
    default:
      if (!node.isText) target.unsupported.push(node.tag);
      return;
  }
};

/**
 * Serializes an Arona tree into an Adaptive Card.
 *
 * Unsupported nodes are skipped and reported instead of failing the render, so
 * a platform-neutral component still shows everything Teams can represent.
 */
export const serializeCard = (root: BotNode): CardSerialization => {
  const target = builder();
  for (const child of root.children) appendNode(child, target);

  const card: AdaptiveCard = {
    type: "AdaptiveCard",
    version: ADAPTIVE_CARD_VERSION,
    $schema: ADAPTIVE_CARD_SCHEMA_URL,
    ...(target.body.length === 0 ? {} : { body: target.body }),
    ...(target.actions.length === 0 ? {} : { actions: target.actions }),
  };

  return {
    card,
    cardId: fingerprintNodes([...root.descendants()]),
    unsupported: target.unsupported,
  };
};
