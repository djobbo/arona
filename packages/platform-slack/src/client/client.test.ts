import { Reliability } from "@arona/core";
import { Clock, Duration, Effect, Redacted } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  AronaSlackClient,
  makeWebClient,
  type SlackMessageRootLike,
  type SlackWebClientCalls,
} from "./index";
import { fakeAction } from "../testing";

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

describe("makeWebClient retries", () => {
  const policy: Reliability.RetryPolicy = {
    ...Reliability.defaultRetryPolicy,
    baseDelay: Duration.millis(1),
    maxAttempts: 3,
    jitter: 0,
  };

  const callsOf = (chat: {
    postMessage: SlackWebClientCalls["postMessage"];
    update: SlackWebClientCalls["update"];
  }): SlackWebClientCalls => chat;

  const request = { channel: "C123", blocks: [] };

  it("waits the provider retryAfter and reuses the same request", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const callsSpy = callsOf({
          postMessage: () => {
            calls += 1;
            if (calls < 3) {
              return Promise.reject({
                code: "slack_webapi_rate_limited_error",
                retryAfter: 0.02,
              });
            }
            return Promise.resolve({ ok: true, channel: "C123", ts: "1" });
          },
          update: () => Promise.resolve({ ok: true, channel: "C123", ts: "1" }),
        });
        const web = makeWebClient(callsSpy, Duration.seconds(5), policy);
        const started = yield* Clock.currentTimeMillis;

        const result = yield* web.chat.postMessage(request);
        const elapsed = (yield* Clock.currentTimeMillis) - started;

        expect(result).toMatchObject({ ok: true });
        expect(calls).toBe(3);
        // Two rejected attempts each waited the provider's 20ms, not the 1ms
        // local backoff.
        expect(elapsed).toBeGreaterThanOrEqual(30);
      }),
    ));

  it("does not retry a postMessage that may already have succeeded", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const callsSpy = callsOf({
          postMessage: () => {
            calls += 1;
            return Promise.reject({ status: 500 });
          },
          update: () => Promise.resolve({ ok: true, channel: "C123", ts: "1" }),
        });
        const web = makeWebClient(callsSpy, Duration.seconds(5), policy);

        yield* Effect.exit(web.chat.postMessage(request));
        expect(calls).toBe(1);
      }),
    ));

  it("retries a transient update", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const callsSpy = callsOf({
          postMessage: () => Promise.resolve({ ok: true, channel: "C123", ts: "1" }),
          update: () => {
            calls += 1;
            if (calls === 1) return Promise.reject({ status: 503 });
            return Promise.resolve({ ok: true, channel: "C123", ts: "1" });
          },
        });
        const web = makeWebClient(callsSpy, Duration.seconds(5), policy);

        const result = yield* web.chat.update({ channel: "C123", ts: "1", blocks: [] });
        expect(result).toMatchObject({ ok: true });
        expect(calls).toBe(2);
      }),
    ));
});
