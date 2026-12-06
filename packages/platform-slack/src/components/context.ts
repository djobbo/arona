import type { View } from "effect/ui";
import type * as Slack from "../vocabulary";

export interface ContextOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/**
 * A Slack Context block: small text and images below the main content.
 *
 * Children are `Text`, `Markdown` or `Image` elements.
 */
export const Context = <Msg, C extends View.Children<Msg>>(
  h: Slack.H<Msg>,
  options: ContextOptions<Msg, C>,
) => h.context.children(options.children);
