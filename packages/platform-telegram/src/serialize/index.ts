import { type BotNode, CodedErrorFields, stringValue } from "@arona/core";
import { Result, Schema } from "effect";
import type { TelegramInlineButton, TelegramMessagePayload } from "../types";
import { MAX_CALLBACK_DATA_BYTES } from "./callback-data";

/** Telegram rejects message bodies longer than 4096 characters. */
export const MAX_MESSAGE_TEXT_LENGTH = 4096;

/** Telegram rejects button labels longer than 64 characters. */
export const MAX_BUTTON_TEXT_LENGTH = 64;

/** The keyboard size Arona allows per message; Telegram has no documented inline limit. */
export const MAX_KEYBOARD_BUTTONS = 100;

/** A tree the Telegram API cannot accept as-is. */
export class TelegramSerializeError extends Schema.TaggedError<
  TelegramSerializeError,
  { readonly brand: unique symbol }
>()("TelegramSerializeError", {
  message: Schema.String,
  nodeId: Schema.String,
  ...CodedErrorFields,
}) {}

const serializeError = (node: BotNode, message: string, repair: string): TelegramSerializeError =>
  new TelegramSerializeError({
    message,
    nodeId: node.id,
    code: "telegram/serialize",
    repair,
  });

/**
 * Escapes the characters Telegram's MarkdownV2 parser treats as formatting.
 *
 * Plain `Text` nodes are escaped so user content is shown, not interpreted.
 * `Markdown` nodes pass through unescaped: their author asked for markdown.
 */
export const escapeMarkdownV2 = (text: string): string =>
  text.replace(/[\\_*[\]()~`>#+\-=|{}.!]/g, (character) => `\\${character}`);

/** The callback data a rendered button carries, when it is interactive. */
export const callbackDataOf = (node: BotNode): string | undefined =>
  stringValue(node, "callbackData") ?? node.customId ?? undefined;

export interface SerializeOptions {
  /** Drops every keyboard, for a historical copy that cannot route. */
  readonly inert?: boolean | undefined;
  /**
   * The callback data a button carries. The host passes its resolved index so
   * the serialized keyboard matches the routing table exactly; without it a
   * button uses its own callback data or custom id.
   */
  readonly callbackData?: ((node: BotNode) => string | undefined) | undefined;
}

const buttonOf = (
  node: BotNode,
  options: SerializeOptions,
): Result.Result<TelegramInlineButton, TelegramSerializeError> => {
  const text = node.textContent();
  if (text.length === 0) {
    return Result.fail(
      serializeError(node, "Inline buttons need a label", "Add text to the Button child"),
    );
  }
  if (text.length > MAX_BUTTON_TEXT_LENGTH) {
    return Result.fail(
      serializeError(
        node,
        `Button label is ${text.length} characters; Telegram allows ${MAX_BUTTON_TEXT_LENGTH}`,
        "Shorten the button label",
      ),
    );
  }
  const url = stringValue(node, "url");
  if (url !== undefined) return Result.succeed({ text, url });
  const callbackData =
    options.callbackData === undefined ? callbackDataOf(node) : options.callbackData(node);
  if (callbackData === undefined) {
    return Result.fail(
      serializeError(
        node,
        "Inline buttons need a url or callback data",
        "Add a url, an onClick handler, or a customId",
      ),
    );
  }
  if (new TextEncoder().encode(callbackData).length > MAX_CALLBACK_DATA_BYTES) {
    return Result.fail(
      serializeError(
        node,
        `Callback data is ${new TextEncoder().encode(callbackData).length} bytes; Telegram allows ${MAX_CALLBACK_DATA_BYTES}`,
        "Shorten the custom id or use a session-bound form",
      ),
    );
  }
  return Result.succeed({ text, callbackData });
};

interface TextBlock {
  readonly text: string;
  /** Whether the author wrote MarkdownV2 rather than literal text. */
  readonly markdown: boolean;
}

interface Collected {
  readonly blocks: ReadonlyArray<TextBlock>;
  readonly rows: ReadonlyArray<ReadonlyArray<TelegramInlineButton>>;
  readonly buttons: number;
}

const empty: Collected = { blocks: [], rows: [], buttons: 0 };

const append = (left: Collected, right: Collected): Collected => ({
  blocks: [...left.blocks, ...right.blocks],
  rows: [...left.rows, ...right.rows],
  buttons: left.buttons + right.buttons,
});

const isTextTag = (node: BotNode): boolean => node.tag === "text" || node.tag === "markdown";

const isStructuralTag = (node: BotNode): boolean =>
  node.tag === "message" ||
  node.tag === "blocks" ||
  node.tag === "container" ||
  node.tag === "fragment" ||
  node.tag === "section" ||
  node.tag === "keyboard";

const isButtonTag = (node: BotNode): boolean => node.tag === "button" || node.tag === "linkButton";

const isDividerTag = (node: BotNode): boolean => node.tag === "divider" || node.tag === "separator";

const collectNodes = (
  nodes: ReadonlyArray<BotNode>,
  options: SerializeOptions,
): Result.Result<Collected, TelegramSerializeError> => {
  let collected = empty;
  for (const node of nodes) {
    const next = collectNode(node, options);
    if (Result.isFailure(next)) return Result.fail(next.failure);
    collected = append(collected, next.success);
  }
  return Result.succeed(collected);
};

/**
 * Serializes one rendered tree into a Telegram message.
 *
 * Telegram has no block vocabulary, so the tree is flattened:
 *
 * - `text` and `markdown` become body text; a message with any `markdown`
 *   switches to MarkdownV2 and plain text is escaped.
 * - `keyboard` and `row` group buttons; buttons outside a row get their own
 *   row, so a Slack `Actions` block degrades to a usable keyboard.
 * - `divider` and `separator` become a horizontal rule in the text.
 * - Structural containers (`message`, `blocks`, `container`, `fragment`,
 *   `section`) contribute their text and buttons.
 * - Any other tag is flattened too: its text is kept, its buttons are kept,
 *   and anything Telegram cannot express is dropped. A Discord `select` or a
 *   Slack `text_input` therefore renders as text instead of failing the send.
 */
const collect = (
  root: BotNode,
  options: SerializeOptions = {},
): Result.Result<Collected, TelegramSerializeError> => {
  const collected = collectNodes(root.children, options);
  if (Result.isFailure(collected)) return Result.fail(collected.failure);
  return Result.succeed(
    options.inert === true ? { ...collected.success, rows: [] } : collected.success,
  );
};

/**
 * Serializes a rendered Telegram tree into the payload the transport sends.
 *
 * Returns a `Result` so the host reports a malformed tree as a target failure
 * with a repair hint, instead of throwing from the renderer's commit. An inert
 * snapshot keeps the text and drops the keyboard: a historical copy has no
 * handlers that could route, and Telegram has no disabled buttons.
 */
export const serializeMessage = (
  root: BotNode,
  options: SerializeOptions = {},
): Result.Result<TelegramMessagePayload, TelegramSerializeError> => {
  const collected = collect(root, options);
  if (Result.isFailure(collected)) return Result.fail(collected.failure);
  const { blocks, rows, buttons } = collected.success;
  const markdown = blocks.some((block) => block.markdown);

  if (buttons > MAX_KEYBOARD_BUTTONS) {
    return Result.fail(
      serializeError(
        root,
        `Message has ${buttons} inline buttons; Telegram allows ${MAX_KEYBOARD_BUTTONS}`,
        "Split the message or drop optional buttons",
      ),
    );
  }

  const body = blocks
    .filter((block) => block.text.length > 0)
    .map((block) => (markdown && !block.markdown ? escapeMarkdownV2(block.text) : block.text))
    .join("\n\n");
  // Telegram refuses an empty message body, so a keyboard-only message gets a
  // zero-width space the user does not see.
  const text = body.length === 0 ? "\u200b" : body;
  if (text.length > MAX_MESSAGE_TEXT_LENGTH) {
    return Result.fail(
      serializeError(
        root,
        `Message text is ${text.length} characters; Telegram allows ${MAX_MESSAGE_TEXT_LENGTH}`,
        "Shorten the text or split it across messages",
      ),
    );
  }

  return Result.succeed({
    text,
    ...(markdown ? { parseMode: "MarkdownV2" as const } : {}),
    keyboard: rows,
  });
};

const collectGroup = (
  node: BotNode,
  options: SerializeOptions,
): Result.Result<Collected, TelegramSerializeError> => collectNodes(node.children, options);

const collectNode = (
  node: BotNode,
  options: SerializeOptions,
): Result.Result<Collected, TelegramSerializeError> => {
  if (node.isText) {
    return Result.succeed({ ...empty, blocks: [{ text: node.text, markdown: false }] });
  }
  if (isTextTag(node)) {
    return Result.succeed({
      ...empty,
      blocks: [{ text: node.textContent(), markdown: node.tag === "markdown" }],
    });
  }
  if (isDividerTag(node)) {
    return Result.succeed({ ...empty, blocks: [{ text: "———", markdown: false }] });
  }
  if (isButtonTag(node)) {
    // An inert historical copy never sends the keyboard, so a button that would
    // be invalid at send time must not fail the paint.
    if (options.inert === true) return Result.succeed(empty);
    const button = buttonOf(node, options);
    if (Result.isFailure(button)) return Result.fail(button.failure);
    return Result.succeed({ ...empty, rows: [[button.success]], buttons: 1 });
  }
  if (node.tag === "row" || node.tag === "actions") {
    const children = collectNodes(node.children, options);
    if (Result.isFailure(children)) return Result.fail(children.failure);
    const { blocks, rows, buttons } = children.success;
    const row = rows.flat();
    return Result.succeed({
      blocks,
      rows: row.length === 0 ? [] : [row],
      buttons,
    });
  }
  if (isStructuralTag(node)) return collectGroup(node, options);
  // Every other tag, including another platform's vocabulary, degrades to the
  // text and buttons it holds.
  return node.children.length === 0
    ? Result.succeed({ ...empty, blocks: [{ text: node.textContent(), markdown: false }] })
    : collectGroup(node, options);
};
