import { mountJsonMessage } from "@arona/platform-discord/worker";
import {
  fakeButtonInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "@arona/platform-discord/testing";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { Counter } from "./counter.ts";

it("renders and updates the Alchemy counter", async () => {
  const channel = new FakeChannel();
  const { root } = await Effect.runPromise(mountJsonMessage(channel.asRef(), Counter, {}));

  const customId = findButtonCustomId(channel.sent[0]);
  await Effect.runPromise(root.interactionListener(fakeButtonInteraction(customId)));

  const text = findComponent(channel.edits[0], (component) => component.type === 10);
  expect(text?.content).toBe("# Count: 1");
  await Effect.runPromise(root.close);
});
