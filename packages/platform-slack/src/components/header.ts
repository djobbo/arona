import type { View } from "effect/ui";
import type * as Slack from "../vocabulary";

/** A Slack Header block: large plain text, at most 150 characters. */
export const Header = <Msg>(h: Slack.H<Msg>, ...content: View.Children<Msg>) =>
  h.header.children(...content);
