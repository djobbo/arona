import type { BotNode } from "@arona/core";
import { Result } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { TelegramHost } from "../host";
import {
  MAX_BUTTON_TEXT_LENGTH,
  MAX_KEYBOARD_BUTTONS,
  MAX_MESSAGE_TEXT_LENGTH,
  escapeMarkdownV2,
  serializeMessage,
} from "./index";

const host = (): TelegramHost => new TelegramHost({ prefix: "test" });

const node = (h: TelegramHost, parent: BotNode, tag: string): BotNode => {
  const created = h.createElement(tag);
  h.insertBefore(parent, created, undefined);
  return created;
};

const text = (h: TelegramHost, parent: BotNode, value: string): BotNode => {
  const created = h.createText(value);
  h.insertBefore(parent, created, undefined);
  return created;
};

const button = (h: TelegramHost, parent: BotNode, label: string, customId?: string): BotNode => {
  const created = node(h, parent, "button");
  text(h, created, label);
  if (customId !== undefined) h.setAttr(created, "customId", customId);
  return created;
};

const payload = (h: TelegramHost) => Result.getOrThrow(serializeMessage(h.container));

describe("serializeMessage", () => {
  it("renders plain text and an inline keyboard", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "Count: 0");
    const keyboard = node(h, message, "keyboard");
    const row = node(h, keyboard, "row");
    button(h, row, "+1", "inc");
    button(h, row, "-1", "dec");

    expect(payload(h)).toEqual({
      text: "Count: 0",
      keyboard: [
        [
          { text: "+1", callbackData: "inc" },
          { text: "-1", callbackData: "dec" },
        ],
      ],
    });
  });

  it("switches to MarkdownV2 and escapes only plain text", () => {
    const h = host();
    const message = node(h, h.container, "message");
    const markdown = node(h, message, "markdown");
    text(h, markdown, "*bold*");
    const plain = node(h, message, "text");
    text(h, plain, "1_000.00");

    expect(payload(h)).toEqual({
      text: "*bold*\n\n1\\_000\\.00",
      parseMode: "MarkdownV2",
      keyboard: [],
    });
    expect(escapeMarkdownV2("_*[]()~`>#+-=|{}.!")).toBe(
      "\\_\\*\\[\\]\\(\\)\\~\\`\\>\\#\\+\\-\\=\\|\\{\\}\\.\\!",
    );
  });

  it("leaves literal text unescaped when the message has no markdown", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "user_name added 1.50");

    expect(payload(h)).toEqual({ text: "user_name added 1.50", keyboard: [] });
  });

  it("gives each free-standing button its own row", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "pick");
    button(h, message, "A", "a");
    button(h, message, "B", "b");

    expect(payload(h).keyboard).toEqual([
      [{ text: "A", callbackData: "a" }],
      [{ text: "B", callbackData: "b" }],
    ]);
  });

  it("renders URL buttons without callback data", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "docs");
    const link = node(h, message, "button");
    text(h, link, "Docs");
    h.setProp(link, "url", "https://example.com");

    expect(payload(h).keyboard).toEqual([[{ text: "Docs", url: "https://example.com" }]]);
  });

  it("uses a zero-width space for a keyboard-only message", () => {
    const h = host();
    const message = node(h, h.container, "message");
    button(h, message, "Only", "only");

    expect(payload(h).text).toBe("\u200b");
  });

  it("degrades a Slack-shaped tree instead of failing", () => {
    const h = host();
    const blocks = node(h, h.container, "blocks");
    const section = node(h, blocks, "section");
    text(h, section, "hello");
    const actions = node(h, blocks, "actions");
    button(h, actions, "+1", "a");
    node(h, blocks, "divider");

    expect(payload(h)).toEqual({
      text: "hello\n\n———",
      keyboard: [[{ text: "+1", callbackData: "a" }]],
    });
  });

  it("flattens unknown leaf nodes such as a Discord select into text", () => {
    const h = host();
    const select = node(h, h.container, "stringSelect");
    text(h, select, "Choose a role");

    expect(payload(h)).toEqual({ text: "Choose a role", keyboard: [] });
  });

  it("drops the keyboard from an inert snapshot but keeps the text", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "frozen");
    button(h, message, "+1", "inc");

    const inert = Result.getOrThrow(serializeMessage(h.container, { inert: true }));
    expect(inert).toEqual({ text: "frozen", keyboard: [] });
  });
});

describe("serializeMessage limits", () => {
  it("rejects a button label longer than 64 characters", () => {
    const h = host();
    const message = node(h, h.container, "message");
    button(h, message, "x".repeat(MAX_BUTTON_TEXT_LENGTH + 1), "long");

    const result = serializeMessage(h.container);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain(`Telegram allows ${MAX_BUTTON_TEXT_LENGTH}`);
    }
  });

  it("rejects message text longer than 4096 characters", () => {
    const h = host();
    const message = node(h, h.container, "message");
    text(h, message, "x".repeat(MAX_MESSAGE_TEXT_LENGTH + 1));

    const result = serializeMessage(h.container);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain(`Telegram allows ${MAX_MESSAGE_TEXT_LENGTH}`);
    }
  });

  it("rejects more than 100 inline buttons", () => {
    const h = host();
    const message = node(h, h.container, "message");
    const keyboard = node(h, message, "keyboard");
    for (let index = 0; index < MAX_KEYBOARD_BUTTONS + 1; index++) {
      button(h, keyboard, `b${index}`, `b${index}`);
    }

    const result = serializeMessage(h.container);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.message).toContain(`Telegram allows ${MAX_KEYBOARD_BUTTONS}`);
    }
  });

  it("rejects an empty button label", () => {
    const h = host();
    const message = node(h, h.container, "message");
    node(h, message, "button");

    const result = serializeMessage(h.container);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) expect(result.failure.message).toContain("label");
  });
});
