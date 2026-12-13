import { Component, View } from "effect/ui";
import * as Context from "effect/Context";
import type { BotNode } from "@arona/core";
import type { GoogleChatHost } from "./host";
import type { GoogleChatActionPayload } from "./transport/types";

const googleChatTags = [
  "card",
  "section",
  "text",
  "decoratedText",
  "image",
  "actions",
  "button",
  "selectionInput",
  "divider",
] as const;

type GoogleChatTag = (typeof googleChatTags)[number];

/** The interaction payloads each tag can send to a view handler. */
interface GoogleChatEvents {
  readonly button: { readonly click: GoogleChatActionPayload };
  readonly selectionInput: { readonly change: GoogleChatActionPayload };
  readonly [tag: string]: Record<string, unknown>;
}

type EventsOf<Tag extends string> = Tag extends keyof GoogleChatEvents
  ? GoogleChatEvents[Tag]
  : Record<string, never>;

/** The typed element builder for one Cards v2 tag. */
export type GoogleChatElement<Msg, Tag extends string = string> = View.ContainerBuilder<
  Msg,
  never,
  EventsOf<Tag>,
  BotNode,
  Tag
>;

type Tags<Msg> = {
  readonly [K in GoogleChatTag]: View.Shorthand<GoogleChatElement<Msg, K>>;
};

/** The type-level Google Chat vocabulary. */
export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

/** The host marker: a Google Chat host provides it while a tree is mounted. */
export class Host extends Context.Service<Host, GoogleChatHost>()(
  "@arona/platform-google-chat/vocabulary/Host",
) {}

export const name = "google-chat";

const tag = <Tag extends GoogleChatTag>(
  tagName: Tag,
): View.Shorthand<GoogleChatElement<never, Tag>> =>
  View.shorthand(new View.ContainerBuilder<never, never, EventsOf<Tag>, BotNode, Tag>(tagName));

/** The root element builders shared by every render. */
export const tags = {
  card: tag("card"),
  section: tag("section"),
  text: tag("text"),
  decoratedText: tag("decoratedText"),
  image: tag("image"),
  actions: tag("actions"),
  button: tag("button"),
  selectionInput: tag("selectionInput"),
  divider: tag("divider"),
} satisfies Tags<never>;

/** The runtime half of the vocabulary. */
export const vocabulary: View.Vocabulary<Elements> = { name, tags };

/** Defines a component with the Google Chat element vocabulary supplied. */
export const component: Component.Define<Elements> = Component.withElements(vocabulary);

/** The view helper bound to a component's message type. */
export type H<Msg> = View.WithTags<Msg, unknown, Elements>;
