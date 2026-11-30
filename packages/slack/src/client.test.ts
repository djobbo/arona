import { Effect, Redacted } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { AronaSlackClient, type SlackMessageRootLike } from "./client";
import { fakeAction } from "./testing";

const fakeRoot = (actionId: string) => {
  const listener = vi.fn(() => Effect.void);
  const root = {
    uuid: "root-1",
    host: {
      handles: (id: string) => id === actionId,
      interactionIds: () => [actionId],
      setInteractionIndex: (listener: (ids: ReadonlyArray<string>) => void) => {
        listener([actionId]);
      },
    },
    interactionListener: listener,
    close: Effect.void,
  } satisfies SlackMessageRootLike;
  return { root, listener };
};

const options = {
  token: Redacted.make("xoxb-test"),
  appToken: Redacted.make("xapp-test"),
  signingSecret: "secret",
};

describe("AronaSlackClient", () => {
  it("routes an action to the owning root", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = yield* AronaSlackClient;
        const { root, listener } = fakeRoot("increment");
        slack.addRoot(root);

        const { payload, acks } = fakeAction("increment");
        yield* slack.handleAction(payload);

        expect(listener).toHaveBeenCalledOnce();
        expect(acks).toHaveLength(0);
      }).pipe(Effect.provide(AronaSlackClient.layer(options))),
    ));

  it("acknowledges an action that no root owns", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = yield* AronaSlackClient;
        slack.addRoot(fakeRoot("increment").root);

        const { payload, acks } = fakeAction("missing");
        yield* slack.handleAction(payload);

        expect(acks).toHaveLength(1);
      }).pipe(Effect.provide(AronaSlackClient.layer(options))),
    ));

  it("removes a root by id", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const slack = yield* AronaSlackClient;
        const { root, listener } = fakeRoot("increment");
        slack.addRoot(root);
        slack.removeInteractionListener(root.uuid);

        const { payload } = fakeAction("increment");
        yield* slack.handleAction(payload);

        expect(listener).not.toHaveBeenCalled();
      }).pipe(Effect.provide(AronaSlackClient.layer(options))),
    ));
});
