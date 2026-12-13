import { Schema } from "effect";

/** A platform whose text formatting we know how to emit safely. */
export const TextPlatform = Schema.Literals(["discord", "slack", "telegram", "plain"]);
export type TextPlatform = Schema.Schema.Type<typeof TextPlatform>;

const tagNames = ["b", "i", "u", "s", "code", "link"] as const;
type TagName = (typeof tagNames)[number];

interface TagFormat {
  readonly open: string;
  readonly close: string;
}

interface FormattingProfile {
  readonly tags: Readonly<Record<TagName, TagFormat>>;
}

const plain: TagFormat = { open: "", close: "" };
const slackUnderline: TagFormat = { open: "", close: "" };

const profiles: Readonly<Record<TextPlatform, FormattingProfile>> = {
  discord: {
    tags: {
      b: { open: "**", close: "**" },
      i: { open: "*", close: "*" },
      u: { open: "__", close: "__" },
      s: { open: "~~", close: "~~" },
      code: { open: "`", close: "`" },
      link: { open: "[", close: "](url)" },
    },
  },
  slack: {
    tags: {
      b: { open: "*", close: "*" },
      i: { open: "_", close: "_" },
      u: slackUnderline,
      s: { open: "~", close: "~" },
      code: { open: "`", close: "`" },
      link: { open: "<url|", close: ">" },
    },
  },
  telegram: {
    tags: {
      b: { open: "<b>", close: "</b>" },
      i: { open: "<i>", close: "</i>" },
      u: { open: "<u>", close: "</u>" },
      s: { open: "<s>", close: "</s>" },
      code: { open: "<code>", close: "</code>" },
      link: { open: '<a href="url">', close: "</a>" },
    },
  },
  plain: {
    tags: {
      b: plain,
      i: plain,
      u: plain,
      s: plain,
      code: plain,
      link: plain,
    },
  },
};

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const escapeAttribute = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const escapeFor = (platform: TextPlatform, value: string): string =>
  platform === "telegram" ? escapeHtml(value) : value;

const escapeLinkUrl = (platform: TextPlatform, url: string): string => {
  if (platform === "telegram") return escapeAttribute(url);
  if (platform === "slack") {
    // Slack wraps a link as <url|label>; the delimiters must not appear raw.
    return url.replaceAll("|", "%7C").replaceAll(">", "%3E").replaceAll("<", "%3C");
  }
  // Discord wraps a link as [label](url); a raw `)` ends the destination.
  return url.replaceAll(")", "%29");
};

const linkFormat = (format: TagFormat, url: string, platform: TextPlatform): TagFormat => {
  const escaped = escapeLinkUrl(platform, url);
  return {
    open: format.open.replace("url", escaped),
    close: format.close.replace("url", escaped),
  };
};

interface OpenTag {
  readonly name: TagName;
  readonly format: TagFormat;
}

const tagPattern = /\[\[(\/?)([A-Za-z][A-Za-z0-9]*)(?:=([^\]\s]+))?\]\]/g;

const tagNameSet = new Set<string>(tagNames);

const isTagName = (value: string | undefined): value is TagName =>
  value !== undefined && tagNameSet.has(value);

/**
 * Renders Arona's neutral `[[tag]]` markup as platform-safe text.
 *
 * Supported tags are bold (`b`), italic (`i`), underline (`u`), strike (`s`),
 * code (`code`), and links (`link=url`). Tags the target platform cannot
 * express are removed while their content is preserved, so a Discord message
 * never leaks `**bold**` into Slack and a plain-text render never leaks either.
 */
export const renderMarkup = (text: string, platform: TextPlatform): string => {
  const profile = profiles[platform];
  const open: Array<OpenTag> = [];
  let output = "";
  let cursor = 0;

  const closeOne = (tag: OpenTag): void => {
    output += tag.format.close;
  };

  for (const match of text.matchAll(tagPattern)) {
    const index = match.index ?? cursor;
    const content = text.slice(cursor, index);
    output += escapeFor(platform, content);
    cursor = index + match[0].length;

    const closing = match[1] === "/";
    const name = match[2];
    if (!isTagName(name)) continue;

    if (closing) {
      const position = open.findLastIndex((tag) => tag.name === name);
      if (position < 0) continue;
      while (open.length > position + 1) {
        const unclosed = open.pop();
        if (unclosed !== undefined) closeOne(unclosed);
      }
      const tag = open.pop();
      if (tag !== undefined) closeOne(tag);
      continue;
    }

    const base = profile.tags[name];
    const url = match[3];
    if (name === "link" && url === undefined) continue;
    const format = name === "link" && url !== undefined ? linkFormat(base, url, platform) : base;
    const tag: OpenTag = { name, format };
    output += format.open;
    open.push(tag);
  }

  output += escapeFor(platform, text.slice(cursor));
  while (open.length > 0) {
    const unclosed = open.pop();
    if (unclosed !== undefined) closeOne(unclosed);
  }
  return output;
};
