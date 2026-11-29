import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { AronaSlackClient, type SlackMessageRootLike } from "./client";
import { fakeAction } from "./testing";

const fakeRoot = (actionId: string) => {
  const listener = vi.fn(() => Effect.void);
  const root = {
    uuid: "root-1",
    host: { handles: (id: string) => id === actionId },
    interactionListener: listener,
    close: Effect.void,
  } satisfies SlackMessageRootLike;
  return { root, listener };
};

const client = () =>
  new AronaSlackClient({
    token: "xoxb-test",
    signingSecret: "secret",
  });

describe("AronaSlackClient", () => {
  it("routes an action to the owning root", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = client();
        const { root, listener } = fakeRoot("increment");
        slack.addRoot(root);

        const { payload, acks } = fakeAction("increment");
        yield* slack.handleAction(payload);

        expect(listener).toHaveBeenCalledOnce();
        expect(acks).toHaveLength(0);
      }),
    ));

  it("acknowledges an action that no root owns", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = client();
        slack.addRoot(fakeRoot("increment").root);

        const { payload, acks } = fakeAction("missing");
        yield* slack.handleAction(payload);

        expect(acks).toHaveLength(1);
      }),
    ));

  it("removes a root by id", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = client();
        const { root, listener } = fakeRoot("increment");
        slack.addRoot(root);
        slack.removeInteractionListener(root.uuid);

        const { payload } = fakeAction("increment");
        yield* slack.handleAction(payload);

        expect(listener).not.toHaveBeenCalled();
      }),
    ));
});
