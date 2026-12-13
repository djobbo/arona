import { Component, View } from "effect/ui";
import * as Context from "effect/Context";
import type { SlackHost } from "./host";
import type { BotNode } from "@arona/core";
import type {
  SlackActionPayload,
  SlackInteractionPayload,
  SlackModalClosePayload,
  SlackModalSubmitPayload,
  SlackOptionsPayload,
} from "./types";

const slackTags = [
  "blocks",
  "section",
  "text",
  "markdown",
  "actions",
  "button",
  "divider",
  "header",
  "context",
  "image",
  "overflow",
  "option",
  "select",
  "multiSelect",
  "externalSelect",
  "multiExternalSelect",
  "usersSelect",
  "multiUsersSelect",
  "channelsSelect",
  "multiChannelsSelect",
  "conversationsSelect",
  "multiConversationsSelect",
  "datepicker",
  "timepicker",
  "radioGroup",
  "checkboxGroup",
  "modal",
  "input",
  "textInput",
] as const;

type SlackTag = (typeof slackTags)[number];

interface SlackEvents {
  readonly button: { readonly click: SlackActionPayload };
  readonly overflow: { readonly change: SlackActionPayload };
  readonly select: { readonly change: SlackActionPayload };
  readonly multiSelect: { readonly change: SlackActionPayload };
  readonly externalSelect: {
    readonly change: SlackActionPayload;
    readonly options: SlackOptionsPayload;
  };
  readonly multiExternalSelect: {
    readonly change: SlackActionPayload;
    readonly options: SlackOptionsPayload;
  };
  readonly usersSelect: { readonly change: SlackActionPayload };
  readonly multiUsersSelect: { readonly change: SlackActionPayload };
  readonly channelsSelect: { readonly change: SlackActionPayload };
  readonly multiChannelsSelect: { readonly change: SlackActionPayload };
  readonly conversationsSelect: { readonly change: SlackActionPayload };
  readonly multiConversationsSelect: { readonly change: SlackActionPayload };
  readonly datepicker: { readonly change: SlackActionPayload };
  readonly timepicker: { readonly change: SlackActionPayload };
  readonly radioGroup: { readonly change: SlackActionPayload };
  readonly checkboxGroup: { readonly change: SlackActionPayload };
  readonly modal: {
    readonly submit: SlackModalSubmitPayload;
    readonly close: SlackModalClosePayload;
  };
  readonly [tag: string]: Record<string, unknown>;
}

type EventsOf<Tag extends string> = Tag extends keyof SlackEvents
  ? SlackEvents[Tag]
  : Record<string, never>;

type SlackElement<Msg, Tag extends string = string> = View.ContainerBuilder<
  Msg,
  never,
  EventsOf<Tag>,
  BotNode,
  Tag
>;

type Tags<Msg> = {
  readonly [K in SlackTag]: View.Shorthand<SlackElement<Msg, K>>;
};

export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

export class Host extends Context.Service<Host, SlackHost>()(
  "@arona/platform-slack/vocabulary/Host",
) {}

export const name = "slack";

const makeTags = (): Readonly<Record<string, SlackElement<any>>> => {
  const out: Record<string, SlackElement<any>> = {};
  for (const tag of slackTags) {
    out[tag] = View.shorthand(
      new View.ContainerBuilder<any, never, Record<string, unknown>, BotNode, any>(
        tag,
      ) as SlackElement<any, any>,
    );
  }
  return out;
};

export const tags = makeTags();

export const vocabulary: View.Vocabulary<Elements> = { name, tags };

export const component: Component.Define<Elements> = Component.withElements(vocabulary);

export type H<Msg> = View.WithTags<Msg, unknown, Elements>;

/** Any Slack interaction a rendered root may receive. */
export type Interaction = SlackInteractionPayload;
