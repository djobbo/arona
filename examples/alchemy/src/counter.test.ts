import { mountJsonMessage } from "@arona/platform-discord/worker";
import {
  fakeButtonInteraction,
  FakeChannel,
  findButtonCustomId,
  findComponent,
} from "@arona/platform-discord/testing";
import { Effect } from "effect";
import { expect, it } from "@effect/vitest";
import { Counter } from "./counter.ts";

it.effect("renders and updates the Alchemy counter", () =>
  Effect.gen(function* () {
    const channel = new FakeChannel();
    const { root } = yield* mountJsonMessage(channel.asRef(), Counter, {});

    const customId = findButtonCustomId(channel.sent[0]);
    yield* root.interactionListener(fakeButtonInteraction(customId));

    const text = findComponent(channel.edits[0], (component) => component.type === 10);
    expect(text?.content).toBe("# Count: 1");
    yield* root.close;
  }),
);
