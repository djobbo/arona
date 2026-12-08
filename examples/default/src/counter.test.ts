import { mountMessage } from "@arona/platform-discord";
import {
  FakeChannel,
  fakeButtonInteraction,
  findButtonCustomId,
  findComponent,
} from "@arona/platform-discord/testing";
import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { Counter } from "./counter";

describe("counter example", () => {
  it.effect("increments and attaches the canvas image", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(channel.asRef(), Counter, {});

      expect(findComponent(channel.sent[0], (c) => c.type === 10)?.content).toBe("# Step: `0`");
      const payload = channel.sent[0] as { files: Array<{ name: string }> };
      expect(payload.files.map((file) => file.name)).toContain("counter.png");

      yield* root.interactionListener(fakeButtonInteraction(findButtonCustomId(channel.sent[0])));

      expect(findComponent(channel.edits[0], (c) => c.type === 10)?.content).toBe("# Step: `1`");
      yield* root.close;
    }),
  );
});
