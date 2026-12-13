import { Schema } from "effect";

/**
 * The typed Cards v2 vocabulary Arona renders.
 *
 * These schemas are the structural contract for the JSON Google Chat accepts.
 * They intentionally cover the widgets Arona can produce; unknown Google Chat
 * fields are not modelled and are dropped when a payload is encoded.
 */

/* Icons and actions -------------------------------------------------------- */

/** An icon shown by a decorated text widget. */
export const GoogleChatIcon = Schema.Struct({
  knownIcon: Schema.optional(Schema.String),
  iconUrl: Schema.optional(Schema.String),
  materialIcon: Schema.optional(
    Schema.Struct({
      name: Schema.String,
      fill: Schema.optional(Schema.Boolean),
      weight: Schema.optional(Schema.Finite),
    }),
  ),
});
export type GoogleChatIcon = typeof GoogleChatIcon.Type;

/** One parameter Google Chat sends back with a card action. */
export const GoogleChatActionParameter = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
});
export type GoogleChatActionParameter = typeof GoogleChatActionParameter.Type;

/** The callback function and parameters Google Chat invokes. */
export const GoogleChatAction = Schema.Struct({
  function: Schema.String,
  parameters: Schema.optional(Schema.Array(GoogleChatActionParameter)),
  loadIndicator: Schema.optional(Schema.Literals(["SPINNER", "NONE"])),
});
export type GoogleChatAction = typeof GoogleChatAction.Type;

/** A link that opens outside the card. */
export const GoogleChatOpenLink = Schema.Struct({
  url: Schema.String,
  openAs: Schema.optional(Schema.Literals(["FULL_SIZE", "OVERLAY"])),
  onClose: Schema.optional(Schema.Literals(["CLOSE", "CONTINUE"])),
});
export type GoogleChatOpenLink = typeof GoogleChatOpenLink.Type;

/** What happens when a button or image is clicked. Exactly one form is valid. */
export const GoogleChatOnClick = Schema.Union([
  Schema.Struct({ action: GoogleChatAction }),
  Schema.Struct({ openLink: GoogleChatOpenLink }),
]);
export type GoogleChatOnClick = typeof GoogleChatOnClick.Type;

/* Widgets ------------------------------------------------------------------ */

/** A paragraph of text. */
export const GoogleChatTextParagraph = Schema.Struct({
  text: Schema.String,
});
export type GoogleChatTextParagraph = typeof GoogleChatTextParagraph.Type;

/** A text row with labels and an optional leading icon. */
export const GoogleChatDecoratedText = Schema.Struct({
  topLabel: Schema.optional(Schema.String),
  text: Schema.String,
  bottomLabel: Schema.optional(Schema.String),
  startIcon: Schema.optional(GoogleChatIcon),
  endIcon: Schema.optional(GoogleChatIcon),
  wrapText: Schema.optional(Schema.Boolean),
});
export type GoogleChatDecoratedText = typeof GoogleChatDecoratedText.Type;

/** An image widget. */
export const GoogleChatImage = Schema.Struct({
  imageUrl: Schema.String,
  altText: Schema.optional(Schema.String),
  onClick: Schema.optional(GoogleChatOnClick),
});
export type GoogleChatImage = typeof GoogleChatImage.Type;

/** A button in a button list. */
export const GoogleChatButton = Schema.Struct({
  text: Schema.String,
  onClick: Schema.optional(GoogleChatOnClick),
  disabled: Schema.optional(Schema.Boolean),
});
export type GoogleChatButton = typeof GoogleChatButton.Type;

/** A horizontal list of buttons. */
export const GoogleChatButtonList = Schema.Struct({
  buttons: Schema.Array(GoogleChatButton),
});
export type GoogleChatButtonList = typeof GoogleChatButtonList.Type;

/** The selection controls Cards v2 supports. */
export const GoogleChatSelectionType = Schema.Literals([
  "CHECKBOX",
  "RADIO_BUTTON",
  "DROPDOWN",
  "MULTIPLE_SELECT",
]);
export type GoogleChatSelectionType = typeof GoogleChatSelectionType.Type;

/** One option in a selection input. */
export const GoogleChatSelectionItem = Schema.Struct({
  text: Schema.String,
  value: Schema.String,
  selected: Schema.optional(Schema.Boolean),
});
export type GoogleChatSelectionItem = typeof GoogleChatSelectionItem.Type;

/** A checkbox, radio button, dropdown or multi-select input. */
export const GoogleChatSelectionInput = Schema.Struct({
  type: GoogleChatSelectionType,
  name: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  items: Schema.Array(GoogleChatSelectionItem),
  onChangeAction: Schema.optional(GoogleChatAction),
});
export type GoogleChatSelectionInput = typeof GoogleChatSelectionInput.Type;

/** One Cards v2 widget. */
export const GoogleChatWidget = Schema.Union([
  Schema.Struct({ textParagraph: GoogleChatTextParagraph }),
  Schema.Struct({ decoratedText: GoogleChatDecoratedText }),
  Schema.Struct({ image: GoogleChatImage }),
  Schema.Struct({ buttonList: GoogleChatButtonList }),
  Schema.Struct({ selectionInput: GoogleChatSelectionInput }),
  Schema.Struct({ divider: Schema.Struct({}) }),
]);
export type GoogleChatWidget = typeof GoogleChatWidget.Type;

/* Cards -------------------------------------------------------------------- */

/** The optional header at the top of a card. */
export const GoogleChatCardHeader = Schema.Struct({
  title: Schema.String,
  subtitle: Schema.optional(Schema.String),
  imageUrl: Schema.optional(Schema.String),
  imageType: Schema.optional(Schema.Literals(["SQUARE", "CIRCLE"])),
});
export type GoogleChatCardHeader = typeof GoogleChatCardHeader.Type;

/** A card section and its widgets. */
export const GoogleChatSection = Schema.Struct({
  header: Schema.optional(Schema.String),
  collapsible: Schema.optional(Schema.Boolean),
  uncollapsibleWidgetsCount: Schema.optional(Schema.Int),
  widgets: Schema.Array(GoogleChatWidget),
});
export type GoogleChatSection = typeof GoogleChatSection.Type;

/** One card. */
export const GoogleChatCard = Schema.Struct({
  header: Schema.optional(GoogleChatCardHeader),
  sections: Schema.Array(GoogleChatSection),
});
export type GoogleChatCard = typeof GoogleChatCard.Type;

/** A card plus the id Google Chat uses for replacement. */
export const GoogleChatCardWithId = Schema.Struct({
  cardId: Schema.String,
  card: GoogleChatCard,
});
export type GoogleChatCardWithId = typeof GoogleChatCardWithId.Type;

/** The body of a Google Chat message Arona sends or edits. */
export const GoogleChatMessagePayload = Schema.Struct({
  text: Schema.optional(Schema.String),
  cardsV2: Schema.Array(GoogleChatCardWithId),
});
export type GoogleChatMessagePayload = typeof GoogleChatMessagePayload.Type;

/* Messages and inbound card actions --------------------------------------- */

/** The message resource fields Arona reads from the Chat API. */
export const GoogleChatMessage = Schema.Struct({
  name: Schema.String,
  space: Schema.optional(Schema.String),
  thread: Schema.optional(Schema.Struct({ name: Schema.String })),
  text: Schema.optional(Schema.String),
  cardsV2: Schema.optional(Schema.Array(GoogleChatCardWithId)),
  createTime: Schema.optional(Schema.String),
});
export type GoogleChatMessage = typeof GoogleChatMessage.Type;

/** A Google Chat user reference. */
export const GoogleChatUser = Schema.Struct({
  name: Schema.String,
  displayName: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
});
export type GoogleChatUser = typeof GoogleChatUser.Type;

/** A Google Chat space reference. */
export const GoogleChatSpace = Schema.Struct({
  name: Schema.String,
  displayName: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
});
export type GoogleChatSpace = typeof GoogleChatSpace.Type;

/** A thread reference. */
export const GoogleChatThread = Schema.Struct({
  name: Schema.String,
});
export type GoogleChatThread = typeof GoogleChatThread.Type;

/** The part of the clicked message the action payload carries. */
export const GoogleChatActionMessage = Schema.Struct({
  name: Schema.String,
  space: Schema.optional(Schema.Struct({ name: Schema.String })),
  thread: Schema.optional(GoogleChatThread),
});
export type GoogleChatActionMessage = typeof GoogleChatActionMessage.Type;

/** Values submitted with a card action. */
export const GoogleChatFormInputValue = Schema.Struct({
  stringInputs: Schema.optional(
    Schema.Struct({
      value: Schema.Array(Schema.String),
    }),
  ),
});
export type GoogleChatFormInputValue = typeof GoogleChatFormInputValue.Type;

/** The `common` envelope Google Chat adds to card actions. */
export const GoogleChatCommon = Schema.Struct({
  formInputs: Schema.optional(Schema.Record(Schema.String, GoogleChatFormInputValue)),
});
export type GoogleChatCommon = typeof GoogleChatCommon.Type;

/** A decoded inbound card action. */
export const GoogleChatCardAction = Schema.Struct({
  type: Schema.optional(Schema.String),
  action: Schema.optional(GoogleChatAction),
  user: Schema.optional(GoogleChatUser),
  space: Schema.optional(GoogleChatSpace),
  message: Schema.optional(GoogleChatActionMessage),
  thread: Schema.optional(GoogleChatThread),
  common: Schema.optional(GoogleChatCommon),
});
export type GoogleChatCardAction = typeof GoogleChatCardAction.Type;
