import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { localizedText, localizeResult } from "./component";
import { defineMessages, message, type Messages } from "./dictionary";
import { renderMarkup } from "./markup";
import { createTranslator } from "./translate";

const dictionary = defineMessages({
  bold: message({
    params: {},
    texts: { en: "[[b]]Bold[[/b]] text" },
  }),
  nested: message({
    params: { name: Schema.String },
    texts: { en: "[[b]]Hi {name}[[/b]] and [[i]]bye[[/i]]" },
  }),
  unsupported: message({
    params: {},
    texts: { en: "[[u]]Under[[/u]] [[nope]]drop[[/nope]]" },
  }),
  link: message({
    params: {},
    texts: { en: "[[link=https://example.com]]Docs[[/link]]" },
  }),
  markup: message({
    params: {},
    texts: { en: "[[b]]safe[[/b]] <script>" },
  }),
  rtl: message({
    params: { name: Schema.String },
    texts: { "ar-EG": "مرحبا {name}" },
  }),
});

describe("platform markup", () => {
  it("maps bold to each platform without leaking another platform's syntax", () => {
    expect(renderMarkup("[[b]]Bold[[/b]]", "discord")).toBe("**Bold**");
    expect(renderMarkup("[[b]]Bold[[/b]]", "slack")).toBe("*Bold*");
    expect(renderMarkup("[[b]]Bold[[/b]]", "telegram")).toBe("<b>Bold</b>");
    expect(renderMarkup("[[b]]Bold[[/b]]", "plain")).toBe("Bold");
  });

  it("nests bold and italic", () => {
    const text = "[[b]]Hi Ada[[/b]] and [[i]]bye[[/i]]";
    expect(renderMarkup(text, "discord")).toBe("**Hi Ada** and *bye*");
    expect(renderMarkup(text, "slack")).toBe("*Hi Ada* and _bye_");
    expect(renderMarkup(text, "telegram")).toBe("<b>Hi Ada</b> and <i>bye</i>");
  });

  it("drops unsupported tags while preserving content", () => {
    const text = "[[u]]Under[[/u]] [[nope]]drop[[/nope]]";
    expect(renderMarkup(text, "slack")).toBe("Under drop");
    expect(renderMarkup(text, "plain")).toBe("Under drop");
    expect(renderMarkup(text, "discord")).toBe("__Under__ drop");
  });

  it("renders links per platform", () => {
    const text = "[[link=https://example.com]]Docs[[/link]]";
    expect(renderMarkup(text, "discord")).toBe("[Docs](https://example.com)");
    expect(renderMarkup(text, "slack")).toBe("<https://example.com|Docs>");
    expect(renderMarkup(text, "telegram")).toBe('<a href="https://example.com">Docs</a>');
    expect(renderMarkup(text, "plain")).toBe("Docs");
  });

  it("keeps query strings in links and escapes platform delimiters", () => {
    const url = "https://example.com/?a=1&b=2";
    expect(renderMarkup(`[[link=${url}]]Docs[[/link]]`, "discord")).toBe(`[Docs](${url})`);
    expect(renderMarkup(`[[link=${url}]]Docs[[/link]]`, "slack")).toBe(`<${url}|Docs>`);
    expect(renderMarkup("[[link=https://example.com/a)b]]Docs[[/link]]", "discord")).toBe(
      "[Docs](https://example.com/a%29b)",
    );
    expect(renderMarkup("[[link=https://example.com/a|b]]Docs[[/link]]", "slack")).toBe(
      "<https://example.com/a%7Cb|Docs>",
    );
  });

  it("closes unclosed tags", () => {
    expect(renderMarkup("[[b]]Hi", "discord")).toBe("**Hi**");
    expect(renderMarkup("[[b]]Hi", "plain")).toBe("Hi");
  });

  it("escapes Telegram HTML content", () => {
    expect(renderMarkup("[[b]]safe[[/b]] <script>", "telegram")).toBe("<b>safe</b> &lt;script&gt;");
  });
});

describe("component helper", () => {
  it("returns platform-safe text with locale metadata", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    expect(localizedText(translator, "bold", {}, "slack")).toEqual({
      text: "*Bold* text",
      locale: "en",
      direction: "ltr",
      platform: "slack",
      missing: false,
    });
  });

  it("carries RTL direction for right-to-left locales", () => {
    const translator = createTranslator(dictionary, { locale: "ar-EG" });
    expect(localizedText(translator, "rtl", { name: "Ada" }, "plain")).toEqual({
      text: "مرحبا Ada",
      locale: "ar-EG",
      direction: "rtl",
      platform: "plain",
      missing: false,
    });
  });

  it("converts a translation result without re-translating", () => {
    const translator = createTranslator(dictionary, { locale: "en" });
    const result = translator.translate("markup", {});
    expect(localizeResult(result, "telegram")).toMatchObject({
      text: "<b>safe</b> &lt;script&gt;",
      platform: "telegram",
      missing: false,
    });
  });

  it("reports missing messages through the component helper", () => {
    const sparse: Messages = dictionary;
    const translator = createTranslator(sparse, { locale: "en" });
    expect(localizedText(translator, "absent", {}, "plain")).toEqual({
      text: "absent",
      locale: "en",
      direction: "ltr",
      platform: "plain",
      missing: true,
    });
    expect(translator.missing[0]?.reason).toBe("missing-key");
  });
});
