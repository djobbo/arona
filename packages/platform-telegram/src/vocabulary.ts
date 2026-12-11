import { Component, View } from "effect/ui";
import * as Context from "effect/Context";
import type { BotNode } from "@arona/core";
import type { TelegramHost } from "./host";
import type { TelegramCallbackQuery } from "./types";

/** Every element the Telegram vocabulary knows how to serialize. */
const telegramTags = ["message", "text", "markdown", "keyboard", "row", "button"] as const;

type TelegramTag = (typeof telegramTags)[number];

/** The interaction payloads each tag can send to a view handler. */
interface TelegramEvents {
  readonly button: { readonly click: TelegramCallbackQuery };
  readonly [tag: string]: Record<string, unknown>;
}

type EventsOf<Tag extends string> = Tag extends keyof TelegramEvents
  ? TelegramEvents[Tag]
  : Record<string, never>;

/** The typed element builder for one Telegram tag. */
type TelegramElement<Msg, Tag extends string = string> = View.ContainerBuilder<
  Msg,
  never,
  EventsOf<Tag>,
  BotNode,
  Tag
>;

/** The element constructors installed on `h`. */
type Tags<Msg> = {
  readonly [K in TelegramTag]: View.Shorthand<TelegramElement<Msg, K>>;
};

/**
 * The type-level Telegram vocabulary.
 *
 * A host layer provides `Host`, so mounting a Telegram root on another host is
 * a type error.
 */
export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

/** The host marker: a Telegram host provides it while a tree is mounted. */
export class Host extends Context.Service<Host, TelegramHost>()(
  "@arona/platform-telegram/vocabulary/Host",
) {}

export const name = "telegram";

const makeTags = (): Readonly<
  Record<TelegramTag, View.ElementBuilder<never, never, Record<string, unknown>, BotNode, string>>
> => ({
  message: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "message">("message"),
  ),
  text: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "text">("text"),
  ),
  markdown: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "markdown">(
      "markdown",
    ),
  ),
  keyboard: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "keyboard">(
      "keyboard",
    ),
  ),
  row: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "row">("row"),
  ),
  button: View.shorthand(
    new View.ContainerBuilder<never, never, Record<string, unknown>, BotNode, "button">("button"),
  ),
});

/** The root element builders shared by every render. */
export const tags = makeTags();

/** The runtime half of the vocabulary. */
export const vocabulary: View.Vocabulary<Elements> = { name, tags };

/** Defines a component with the Telegram element vocabulary supplied. */
export const component: Component.Define<Elements> = Component.withElements(vocabulary);

/** The view helper bound to a component's message type. */
export type H<Msg> = View.WithTags<Msg, unknown, Elements>;
