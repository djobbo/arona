import { Component, View } from "effect/ui";
import * as Context from "effect/Context";
import type { BotNode } from "@arona/core";
import type { TeamsHost } from "./host";
import type { TeamsInvokePayload } from "./types";

const teamsTags = [
  "card",
  "text",
  "factSet",
  "fact",
  "image",
  "actions",
  "submit",
  "input",
] as const;

export type TeamsTag = (typeof teamsTags)[number];

interface TeamsEvents {
  readonly submit: { readonly submit: TeamsInvokePayload };
  readonly [tag: string]: Record<string, unknown>;
}

type EventsOf<Tag extends string> = Tag extends keyof TeamsEvents
  ? TeamsEvents[Tag]
  : Record<string, never>;

type TeamsElement<Msg, Tag extends string = string> = View.ContainerBuilder<
  Msg,
  never,
  EventsOf<Tag>,
  BotNode,
  Tag
>;

type Tags<Msg> = {
  readonly [K in TeamsTag]: View.Shorthand<TeamsElement<Msg, K>>;
};

export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

export class Host extends Context.Service<Host, TeamsHost>()(
  "@arona/platform-teams/vocabulary/Host",
) {}

export const name = "teams";

type RuntimeTag = View.ContainerBuilder<
  never,
  never,
  Record<string, never>,
  BotNode,
  TeamsTag
>;

const builderFor = (tag: TeamsTag): RuntimeTag =>
  new View.ContainerBuilder<never, never, Record<string, never>, BotNode, TeamsTag>(tag);

/**
 * The runtime tag builders, installed on `h` for every render.
 *
 * Each builder is concrete: the vocabulary carries the message type in its
 * `Elements` declaration rather than in the shared runtime table.
 */
export const tags = {
  card: View.shorthand(builderFor("card")),
  text: View.shorthand(builderFor("text")),
  factSet: View.shorthand(builderFor("factSet")),
  fact: View.shorthand(builderFor("fact")),
  image: View.shorthand(builderFor("image")),
  actions: View.shorthand(builderFor("actions")),
  submit: View.shorthand(builderFor("submit")),
  input: View.shorthand(builderFor("input")),
};

export const vocabulary: View.Vocabulary<Elements> = { name, tags };

export const component: Component.Define<Elements> = Component.withElements(vocabulary);

export type H<Msg> = View.WithTags<Msg, unknown, Elements>;
