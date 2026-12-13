import { type BotNode, booleanValue, numberValue, stringValue } from "@arona/core";
import { Option, Schema } from "effect";
import { ACTION_FUNCTION, ACTION_ID_PARAMETER } from "../constants";
import {
  GoogleChatSelectionItem,
  GoogleChatSelectionType,
  type GoogleChatButton,
  type GoogleChatCard,
  type GoogleChatCardWithId,
  type GoogleChatDecoratedText,
  type GoogleChatMessagePayload,
  type GoogleChatSection,
  type GoogleChatWidget,
} from "../schema";

const textOf = (node: BotNode): string => node.textContent();

/** The stable action id Google Chat sends back for an interactive node. */
export const actionIdOf = (node: BotNode): string =>
  node.customId ?? stringValue(node, "actionId") ?? node.explicitCustomId ?? node.id;

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value;

const serializeText = (node: BotNode): GoogleChatWidget | undefined => {
  const text = textOf(node);
  return text.trim().length === 0 ? undefined : { textParagraph: { text } };
};

const serializeDecoratedText = (node: BotNode): GoogleChatWidget | undefined => {
  const text = textOf(node);
  if (text.trim().length === 0) return undefined;

  const topLabel = nonEmpty(stringValue(node, "topLabel"));
  const bottomLabel = nonEmpty(stringValue(node, "bottomLabel"));
  const iconUrl = nonEmpty(stringValue(node, "iconUrl"));
  const wrapText = booleanValue(node, "wrapText");

  const decoratedText: GoogleChatDecoratedText = {
    text,
    ...(topLabel === undefined ? {} : { topLabel }),
    ...(bottomLabel === undefined ? {} : { bottomLabel }),
    ...(iconUrl === undefined ? {} : { startIcon: { iconUrl } }),
    ...(wrapText === undefined ? {} : { wrapText }),
  };
  return { decoratedText };
};

const serializeImage = (node: BotNode): GoogleChatWidget | undefined => {
  const imageUrl = nonEmpty(stringValue(node, "imageUrl") ?? stringValue(node, "url"));
  if (imageUrl === undefined) return undefined;
  const altText = nonEmpty(stringValue(node, "altText"));
  return { image: { imageUrl, ...(altText === undefined ? {} : { altText }) } };
};

const serializeButton = (node: BotNode): GoogleChatButton => {
  const text = textOf(node);
  if (text.trim().length === 0) {
    throw new Error(`Button ${node.id} must contain text`);
  }
  const url = nonEmpty(stringValue(node, "url"));
  const disabled = booleanValue(node, "disabled");
  const action: GoogleChatButton["onClick"] =
    url === undefined
      ? {
          action: {
            function: ACTION_FUNCTION,
            parameters: [{ key: ACTION_ID_PARAMETER, value: actionIdOf(node) }],
          },
        }
      : { openLink: { url } };

  return {
    text,
    onClick: action,
    ...(disabled === undefined ? {} : { disabled }),
  };
};

const serializeActions = (node: BotNode): GoogleChatWidget | undefined => {
  const buttons = node.children
    .filter((child) => !child.isText && child.tag === "button")
    .map(serializeButton);
  return buttons.length === 0 ? undefined : { buttonList: { buttons } };
};

const serializeSelectionInput = (node: BotNode): GoogleChatWidget | undefined => {
  const items = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.Array(GoogleChatSelectionItem))(node.props["items"]),
  );
  if (items === undefined || items.length === 0) return undefined;

  const selectionType =
    Option.getOrUndefined(
      Schema.decodeUnknownOption(GoogleChatSelectionType)(
        stringValue(node, "selectionType") ?? "DROPDOWN",
      ),
    ) ?? "DROPDOWN";
  const name = nonEmpty(stringValue(node, "name"));
  const label = nonEmpty(stringValue(node, "label"));
  const hasHandler =
    Object.keys(node.handlers).length > 0 && booleanValue(node, "disabled") !== true;

  return {
    selectionInput: {
      type: selectionType,
      items,
      ...(name === undefined ? {} : { name }),
      ...(label === undefined ? {} : { label }),
      ...(hasHandler
        ? {
            onChangeAction: {
              function: ACTION_FUNCTION,
              parameters: [{ key: ACTION_ID_PARAMETER, value: actionIdOf(node) }],
            },
          }
        : {}),
    },
  };
};

const serializeUnknown = (node: BotNode): ReadonlyArray<GoogleChatWidget> => {
  const nested = serializeWidgets(node.children);
  if (nested.length > 0) return nested;
  const widget = serializeText(node);
  return widget === undefined ? [] : [widget];
};

const serializeWidget = (node: BotNode): ReadonlyArray<GoogleChatWidget> => {
  switch (node.tag) {
    case "text": {
      const widget = serializeText(node);
      return widget === undefined ? [] : [widget];
    }
    case "decoratedText": {
      const widget = serializeDecoratedText(node);
      return widget === undefined ? [] : [widget];
    }
    case "image": {
      const widget = serializeImage(node);
      return widget === undefined ? [] : [widget];
    }
    case "actions": {
      const widget = serializeActions(node);
      return widget === undefined ? [] : [widget];
    }
    case "selectionInput": {
      const widget = serializeSelectionInput(node);
      return widget === undefined ? [] : [widget];
    }
    case "divider":
      return [{ divider: {} }];
    case "section":
    case "card":
      return serializeWidgets(node.children);
    default:
      return serializeUnknown(node);
  }
};

const serializeWidgets = (nodes: ReadonlyArray<BotNode>): ReadonlyArray<GoogleChatWidget> => {
  const widgets: Array<GoogleChatWidget> = [];
  let buttons: Array<GoogleChatButton> = [];

  const flushButtons = (): void => {
    if (buttons.length === 0) return;
    widgets.push({ buttonList: { buttons } });
    buttons = [];
  };

  for (const node of nodes) {
    if (node.isText) continue;
    if (node.tag === "button") {
      buttons.push(serializeButton(node));
      continue;
    }
    flushButtons();
    widgets.push(...serializeWidget(node));
  }
  flushButtons();
  return widgets;
};

const serializeSection = (node: BotNode): GoogleChatSection | undefined => {
  const widgets = serializeWidgets(node.children);
  if (widgets.length === 0) return undefined;

  const header = nonEmpty(stringValue(node, "header"));
  const collapsible = booleanValue(node, "collapsible");
  const uncollapsibleWidgetsCount = numberValue(node, "uncollapsibleWidgetsCount");
  const count =
    uncollapsibleWidgetsCount !== undefined && Number.isInteger(uncollapsibleWidgetsCount)
      ? uncollapsibleWidgetsCount
      : undefined;

  return {
    widgets,
    ...(header === undefined ? {} : { header }),
    ...(collapsible === undefined ? {} : { collapsible }),
    ...(count === undefined ? {} : { uncollapsibleWidgetsCount: count }),
  };
};

const serializeCard = (node: BotNode): GoogleChatCardWithId | undefined => {
  const sections: Array<GoogleChatSection> = [];
  const loose: Array<BotNode> = [];

  const flushLoose = (): void => {
    if (loose.length === 0) return;
    const widgets = serializeWidgets(loose);
    loose.length = 0;
    if (widgets.length > 0) sections.push({ widgets });
  };

  for (const child of node.children) {
    if (child.isText) continue;
    if (child.tag === "section") {
      flushLoose();
      const section = serializeSection(child);
      if (section !== undefined) sections.push(section);
      continue;
    }
    loose.push(child);
  }
  flushLoose();

  const title = nonEmpty(stringValue(node, "title"));
  const subtitle = nonEmpty(stringValue(node, "subtitle"));
  const imageUrl = nonEmpty(stringValue(node, "imageUrl"));
  const imageType = stringValue(node, "imageType");
  const header =
    title === undefined
      ? undefined
      : {
          title,
          ...(subtitle === undefined ? {} : { subtitle }),
          ...(imageUrl === undefined ? {} : { imageUrl }),
          ...(imageType === "SQUARE" || imageType === "CIRCLE" ? { imageType } : {}),
        };

  if (header === undefined && sections.length === 0) return undefined;
  const card: GoogleChatCard = {
    sections,
    ...(header === undefined ? {} : { header }),
  };
  return { cardId: node.id, card };
};

/**
 * Serializes a rendered node tree into a Google Chat message payload.
 *
 * Known composition is normalized into valid Cards v2 (adjacent buttons become
 * a button list, nested sections flatten) and unknown nodes degrade to their
 * supported children or text instead of failing the whole message.
 */
export const serializeMessage = (root: BotNode): GoogleChatMessagePayload => {
  const cards: Array<GoogleChatCardWithId> = [];
  let loose: Array<BotNode> = [];

  const flushLoose = (): void => {
    if (loose.length === 0) return;
    const widgets = serializeWidgets(loose);
    loose = [];
    if (widgets.length > 0) {
      cards.push({
        cardId: `${root.id}-card-${cards.length + 1}`,
        card: { sections: [{ widgets }] },
      });
    }
  };

  for (const child of root.children) {
    if (child.isText) continue;
    if (child.tag === "card") {
      flushLoose();
      const card = serializeCard(child);
      if (card !== undefined) cards.push(card);
      continue;
    }
    loose.push(child);
  }
  flushLoose();

  return { cardsV2: cards };
};
