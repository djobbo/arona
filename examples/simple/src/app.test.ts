import { mountMessage } from "@arona/platform-discord";
import {
  asDiscordInteraction,
  FakeChannel,
  fakeButtonInteraction,
  findButtonCustomId,
} from "@arona/platform-discord/testing";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { App } from "./app";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const textOf = (payload: unknown) => {
  const texts: string[] = [];
  const walk = (value: unknown) => {
    if (!isRecord(value)) return;
    const record = value;
    if (record.type === 10 && typeof record.content === "string") {
      texts.push(record.content);
    }
    for (const child of Object.values(record)) {
      if (Array.isArray(child)) child.forEach(walk);
      else if (typeof child === "object") walk(child);
    }
  };
  walk(payload);
  return texts;
};

describe("simple example", () => {
  it("counts, opens a modal, and stores the submitted value", async () => {
    const channel = new FakeChannel();
    const { root } = await Effect.runPromise(
      mountMessage(channel.asRef(), App, {
        message: { content: "hello" },
      }),
    );

    expect(textOf(channel.sent[0]).join("\n")).toContain("Original Message: `hello`");

    const firstCustomId = findButtonCustomId(channel.sent[0]);
    await Effect.runPromise(root.interactionListener(fakeButtonInteraction(firstCustomId)));
    expect(textOf(channel.edits[0]).join("\n")).toContain("Count `1`");

    // The modal is not shown for a non-BaseInteraction fake; click the second
    // rendered button by custom id instead.
    const buttons = [...root.host.container.descendants()].filter((node) => node.tag === "button");
    const openModalButton = buttons.at(-1);
    expect(openModalButton?.customId).toBeDefined();
    await Effect.runPromise(
      root.interactionListener(fakeButtonInteraction(openModalButton!.customId!)),
    );

    const modal = [...root.host.container.descendants()].find((node) => node.tag === "modal");
    expect(modal).toBeDefined();
    if (!modal?.customId) return;

    await Effect.runPromise(
      root.interactionListener(
        asDiscordInteraction({
          customId: modal.customId,
          replied: false,
          deferred: false,
          isButton: () => false,
          isStringSelectMenu: () => false,
          isAnySelectMenu: () => false,
          isChatInputCommand: () => false,
          isModalSubmit: () => true,
          isRepliable: () => true,
          reply: () => Effect.undefined,
          deferUpdate: Effect.void,
          fields: {
            getTextInputValue: () => "submitted",
            getCheckbox: () => true,
            getRadioGroup: () => "pro",
          },
        }),
      ),
    );

    expect(textOf(channel.edits.at(-1)).join("\n")).toContain("Submitted: `submitted`");
    await Effect.runPromise(root.close);
  });
});
