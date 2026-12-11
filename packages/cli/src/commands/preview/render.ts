import { Schema } from "effect";

export type PreviewPlatform = "discord" | "slack";

type Json = Schema.Json;

const isRecord = (value: Json | undefined): value is { readonly [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const recordOf = (value: Json | undefined): { readonly [key: string]: Json } =>
  isRecord(value) ? value : {};

const arrayOf = (value: Json | undefined): ReadonlyArray<Json> =>
  Array.isArray(value) ? value : [];

const stringOf = (value: Json | undefined): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const renderInline = (text: string): string => {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  html = html.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  html = html.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" rel="noreferrer">$1</a>');
  return html.replace(/\n/g, "<br>");
};

const buttonStyle = (style: Json | undefined): string => {
  switch (style) {
    case 1:
      return "primary";
    case 3:
      return "success";
    case 4:
      return "danger";
    default:
      return "secondary";
  }
};

const emojiOf = (value: Json | undefined): string => {
  if (typeof value === "string") return value;
  if (isRecord(value)) return stringOf(value["name"]) ?? "";
  return "";
};

const renderButton = (component: Json): string => {
  const record = recordOf(component);
  const label = stringOf(record["label"]) ?? emojiOf(record["emoji"]);
  const disabled = record["disabled"] === true;
  const url = stringOf(record["url"]);
  const style = buttonStyle(record["style"]);
  const content = `<span>${renderInline(label)}</span>`;
  return url === undefined
    ? `<span class="button ${style}${disabled ? " disabled" : ""}">${content}</span>`
    : `<a class="button ${style} link${disabled ? " disabled" : ""}" href="${escapeHtml(url)}" rel="noreferrer">${content}</a>`;
};

const renderDiscordComponent = (component: Json): string => {
  const record = recordOf(component);
  switch (record["type"]) {
    case 1:
      return `<div class="action-row">${arrayOf(record["components"])
        .map(renderDiscordComponent)
        .join("")}</div>`;
    case 2:
      return renderButton(component);
    case 3:
    case 5:
    case 6:
    case 7:
    case 8: {
      const placeholder = stringOf(record["placeholder"]) ?? "Select an option";
      const options = arrayOf(record["options"]);
      return `<div class="select"><span>${escapeHtml(placeholder)}</span><span class="chevron">▾</span>${
        options.length === 0
          ? ""
          : `<div class="select-options">${options
              .map((option) => renderInline(stringOf(recordOf(option)["label"]) ?? ""))
              .join("")}</div>`
      }</div>`;
    }
    case 9: {
      const accessory = record["accessory"];
      return `<div class="section"><div class="section-text">${arrayOf(record["components"])
        .map(renderDiscordComponent)
        .join("")}</div>${
        isRecord(accessory)
          ? `<div class="section-accessory">${renderDiscordComponent(accessory)}</div>`
          : ""
      }</div>`;
    }
    case 10:
      return `<div class="text">${renderInline(stringOf(record["content"]) ?? "")}</div>`;
    case 11: {
      const media = recordOf(record["media"]);
      const url = stringOf(media["url"]);
      return url === undefined
        ? ""
        : `<img class="thumbnail" src="${escapeHtml(url)}" alt="${escapeHtml(stringOf(media["description"]) ?? "")}">`;
    }
    case 12:
      return `<div class="gallery">${arrayOf(record["items"])
        .map(renderDiscordComponent)
        .join("")}</div>`;
    case 13: {
      const file = recordOf(record["file"]);
      const url = stringOf(file["url"]) ?? stringOf(file["name"]) ?? "attachment";
      return `<div class="file">📎 ${escapeHtml(url)}</div>`;
    }
    case 14:
      return '<hr class="separator">';
    case 17: {
      const accent = record["accent_color"];
      const border =
        typeof accent === "number"
          ? ` style="border-left:4px solid #${accent.toString(16).padStart(6, "0")}"`
          : "";
      return `<div class="container"${border}>${arrayOf(record["components"])
        .map(renderDiscordComponent)
        .join("")}</div>`;
    }
    default:
      return `<pre class="unknown">${escapeHtml(JSON.stringify(record, null, 2))}</pre>`;
  }
};

const textBlock = (value: Json | undefined): string => {
  if (!isRecord(value)) return "";
  return renderInline(stringOf(value["text"]) ?? "");
};

const renderSlackButton = (element: Json): string => {
  const record = recordOf(element);
  if (record["type"] !== "button") {
    return `<pre class="unknown">${escapeHtml(JSON.stringify(record, null, 2))}</pre>`;
  }
  const text = record["text"];
  const label = isRecord(text) ? (stringOf(text["text"]) ?? "") : (stringOf(record["label"]) ?? "");
  const style =
    record["style"] === "primary"
      ? "primary"
      : record["style"] === "danger"
        ? "danger"
        : "secondary";
  const url = stringOf(record["url"]);
  return url === undefined
    ? `<span class="button ${style}">${renderInline(label)}</span>`
    : `<a class="button ${style} link" href="${escapeHtml(url)}" rel="noreferrer">${renderInline(label)}</a>`;
};

const renderSlackBlock = (block: Json): string => {
  const record = recordOf(block);
  const type = record["type"];
  switch (type) {
    case "section": {
      const accessory = record["accessory"];
      const fields = arrayOf(record["fields"]);
      return `<div class="section">${textBlock(record["text"])}${
        fields.length === 0
          ? ""
          : `<div class="fields">${fields
              .map(textBlock)
              .map((field) => `<div>${field}</div>`)
              .join("")}</div>`
      }${
        isRecord(accessory) && accessory["type"] === "button"
          ? `<div class="section-accessory">${renderSlackButton(accessory)}</div>`
          : ""
      }</div>`;
    }
    case "actions":
      return `<div class="action-row">${arrayOf(record["elements"])
        .map(renderSlackButton)
        .join("")}</div>`;
    case "divider":
      return '<hr class="separator">';
    case "header":
      return `<h2>${textBlock(record["text"])}</h2>`;
    case "context":
      return `<div class="context">${arrayOf(record["elements"]).map(textBlock).join(" ")}</div>`;
    case "image": {
      const url = stringOf(record["image_url"]);
      return url === undefined
        ? ""
        : `<img class="gallery-image" src="${escapeHtml(url)}" alt="${escapeHtml(stringOf(record["alt_text"]) ?? "")}">`;
    }
    default:
      return `<pre class="unknown">${escapeHtml(JSON.stringify(record, null, 2))}</pre>`;
  }
};

/** Renders a platform snapshot into the inert preview page body. */
export const renderPreviewBody = (platform: PreviewPlatform, snapshot: Json): string => {
  if (platform === "discord") {
    const record = recordOf(snapshot);
    return `<div class="message discord">${arrayOf(record["components"])
      .map(renderDiscordComponent)
      .join("")}</div>`;
  }
  return `<div class="message slack">${arrayOf(snapshot).map(renderSlackBlock).join("")}</div>`;
};

const platformStyles: Readonly<Record<PreviewPlatform, string>> = {
  discord: `
    body { background: #313338; color: #dbdee1; font-family: "gg sans", "Noto Sans", sans-serif; }
    .message { background: #2b2d31; border-radius: 10px; padding: 20px; max-width: 620px; }
    .button.primary { background: #5865f2; color: white; }
    .button.success { background: #248046; color: white; }
    .button.danger { background: #da373c; color: white; }
    .button.secondary { background: #4e5058; color: white; }
    a.button { text-decoration: none; }
  `,
  slack: `
    body { background: #f8f8f8; color: #1d1c1d; font-family: "Slack-Lato", "Noto Sans", sans-serif; }
    .message { background: #ffffff; border: 1px solid #e1e1e1; border-radius: 10px; padding: 20px; max-width: 620px; }
    .button.primary { background: #007a5a; color: white; }
    .button.danger { background: #e01e5a; color: white; }
    .button.secondary { background: white; color: #1d1c1d; border: 1px solid #dddddd; }
    a.button { text-decoration: none; }
  `,
};

const baseStyles = `
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; padding: 32px; display: flex; flex-direction: column; gap: 18px; align-items: center; }
  header { width: 100%; max-width: 720px; display: flex; align-items: baseline; justify-content: space-between; gap: 16px; }
  header h1 { font-size: 16px; margin: 0; font-weight: 600; opacity: 0.9; }
  header p { margin: 0; font-size: 12px; opacity: 0.6; }
  .message { width: 100%; }
  .text { font-size: 15px; line-height: 1.45; margin: 4px 0; white-space: pre-wrap; }
  .text h1, .text h2, .text h3 { margin: 6px 0; }
  .container { display: flex; flex-direction: column; gap: 8px; margin: 8px 0; padding: 12px; border: 1px solid rgba(128,128,128,0.25); border-radius: 8px; }
  .action-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
  .button { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 4px; font-size: 14px; font-weight: 500; cursor: default; }
  .button.disabled { opacity: 0.5; }
  .section { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin: 6px 0; }
  .section-text { flex: 1; }
  .section-accessory { flex: 0 0 auto; }
  .select { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; border-radius: 4px; background: rgba(128,128,128,0.18); font-size: 14px; min-width: 220px; }
  .select-options { display: none; }
  .chevron { opacity: 0.7; }
  .separator { border: none; border-top: 1px solid rgba(128,128,128,0.3); margin: 10px 0; }
  .thumbnail, .gallery-image { max-width: 100%; border-radius: 6px; margin: 6px 0; }
  .gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
  .file { font-size: 13px; opacity: 0.85; }
  .context, .fields { font-size: 13px; opacity: 0.75; display: flex; flex-wrap: wrap; gap: 8px; }
  .unknown { font-size: 12px; overflow: auto; background: rgba(0,0,0,0.2); padding: 10px; border-radius: 6px; }
  code { background: rgba(128,128,128,0.2); padding: 1px 4px; border-radius: 3px; font-size: 0.9em; }
  .meta { width: 100%; max-width: 720px; font-size: 12px; opacity: 0.6; }
  .meta summary { cursor: pointer; }
  .meta pre { overflow: auto; max-height: 340px; }
`;

/** The complete inert page served by `arona preview`. */
export const renderPreviewHtml = (options: {
  readonly platform: PreviewPlatform;
  readonly component: string;
  readonly snapshot: Json;
}): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Arona preview — ${escapeHtml(options.component)}</title>
<style>${baseStyles}${platformStyles[options.platform]}</style>
</head>
<body>
<header>
  <h1>${escapeHtml(options.component)}</h1>
  <p>${options.platform} preview · no token required</p>
</header>
${renderPreviewBody(options.platform, options.snapshot)}
<details class="meta"><summary>snapshot JSON</summary><pre>${escapeHtml(
  JSON.stringify(options.snapshot, null, 2),
)}</pre></details>
</body>
</html>`;
