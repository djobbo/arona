import { TextDisplayBuilder } from "discord.js";
import { describe, expect, it } from "vite-plus/test";
import { DiscordMessageTarget } from "./target";
import type { MessageSnapshot, WorkerInteractionRef } from "./types";

const snapshot: MessageSnapshot = { components: [], files: [] };
const nextSnapshot: MessageSnapshot = {
  components: [new TextDisplayBuilder({ content: "next" }).toJSON()],
  files: [],
};

const interaction = () => {
  const calls = { replies: 0, edits: 0 };
  const message = {
    id: "message",
    channelId: "channel",
    edit: async () => {
      calls.edits++;
      return message;
    },
    reply: async () => message,
  };
  const ref = {
    isRepliable: () => true,
    reply: async () => {
      calls.replies++;
      return { resource: { message } };
    },
    editReply: async () => {
      calls.edits++;
      return message;
    },
  } satisfies WorkerInteractionRef;
  return { ref, calls, message };
};

describe("DiscordMessageTarget", () => {
  it("edits an ephemeral interaction reply with editReply", async () => {
    const { ref, calls } = interaction();
    const target = new DiscordMessageTarget(ref, { ephemeral: true });
    target.queue(snapshot);
    expect(await target.ready).toBeDefined();
    await target.whenIdle();
    expect(calls.replies).toBe(1);

    target.queue(nextSnapshot);
    await target.whenIdle();
    // An ephemeral message cannot be fetched/edited as a channel message.
    expect(calls.edits).toBe(1);
  });

  it("edits a normal interaction reply through the message", async () => {
    const { ref, calls, message } = interaction();
    const target = new DiscordMessageTarget(ref);
    target.queue(snapshot);
    await target.ready;
    await target.whenIdle();
    expect(calls.replies).toBe(1);

    target.queue(nextSnapshot);
    await target.whenIdle();
    expect(calls.edits).toBe(1);
    expect(target.message).toBe(message);
  });

  it("does not send the same snapshot twice", async () => {
    const { ref, calls } = interaction();
    const target = new DiscordMessageTarget(ref);
    target.queue(snapshot);
    await target.ready;
    await target.whenIdle();
    target.queue(snapshot);
    await target.whenIdle();
    expect(calls.replies).toBe(1);
    expect(calls.edits).toBe(0);
  });
});
