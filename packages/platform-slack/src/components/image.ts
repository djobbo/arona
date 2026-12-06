import type * as Slack from "../vocabulary";

export interface ImageOptions {
  /** A publicly reachable image URL. */
  readonly url: string;
  /** The alt text Slack shows and screen readers announce. */
  readonly altText: string;
  readonly title?: string;
}

/** A Slack Image block. */
export const Image = <Msg>(h: Slack.H<Msg>, options: ImageOptions) =>
  h.image.attr("url", options.url).attr("altText", options.altText).attr("title", options.title);
