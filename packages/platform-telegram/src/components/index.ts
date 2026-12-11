import type { View } from "effect/ui";
import type { TelegramCallbackQuery } from "../types";
import type * as Telegram from "../vocabulary";

/* Layout ------------------------------------------------------------------- */

export interface MessageOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/**
 * The Telegram message. It holds body text and one optional keyboard.
 *
 * Unlike Slack and Discord, Telegram has no block list: the serializer
 * flattens whatever the children hold into one text body and one inline
 * keyboard.
 */
export const Message = <Msg, C extends View.Children<Msg>>(
  h: Telegram.H<Msg>,
  options: MessageOptions<Msg, C>,
) => h.message.children(options.children);

export interface KeyboardOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/** The inline keyboard under a message. Its children are Rows. */
export const Keyboard = <Msg, C extends View.Children<Msg>>(
  h: Telegram.H<Msg>,
  options: KeyboardOptions<Msg, C>,
) => h.keyboard.children(options.children);

export interface RowOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/** One row of inline buttons. Keep rows short: phones wrap them. */
export const Row = <Msg, C extends View.Children<Msg>>(
  h: Telegram.H<Msg>,
  options: RowOptions<Msg, C>,
) => h.row.children(options.children);

/* Text --------------------------------------------------------------------- */

/** Plain message text. Telegram renders it literally; the host escapes it. */
export const Text = <Msg>(h: Telegram.H<Msg>, ...content: View.Children<Msg>) =>
  h.text.children(...content);

/** Message text written in Telegram's MarkdownV2 syntax, passed through as-is. */
export const Markdown = <Msg>(h: Telegram.H<Msg>, ...content: View.Children<Msg>) =>
  h.markdown.children(...content);

/* Buttons ------------------------------------------------------------------ */

export interface ButtonOptions<Msg, C extends View.Children<Msg>> {
  /**
   * A stable id for this button. It becomes the callback data, so it must fit
   * Telegram's 64-byte limit; the host rejects one that does not.
   */
  readonly customId?: string;
  /** Opens this URL instead of sending a callback query. */
  readonly url?: string;
  /** Sends a callback query when the button is pressed. */
  readonly onClick?: View.Handler<Msg, TelegramCallbackQuery>;
  readonly children: C;
}

/** An inline keyboard button. Place it in a Row or directly in a Keyboard. */
export const Button = <Msg, C extends View.Children<Msg>>(
  h: Telegram.H<Msg>,
  options: ButtonOptions<Msg, C>,
) => {
  const base = h.button.attr("customId", options.customId).prop("url", options.url);
  const withHandler = options.onClick === undefined ? base : base.on("click", options.onClick);
  return withHandler.children(options.children);
};
