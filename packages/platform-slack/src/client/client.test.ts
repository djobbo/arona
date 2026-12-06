import { Reliability } from "@arona/core";
import type { App } from "@slack/bolt";
import { Duration, Effect, Redacted } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { AronaSlackClient, makeWebClient, type SlackMessageRootLike } from "./index";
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

  const fakeApp = (chat: {
    postMessage: () => Promise<unknown>;
    update: () => Promise<unknown>;
  }): App => ({ client: { chat } }) as unknown as App;

  const request = { channel: "C123", blocks: [] };

  it("retries a rate-limited postMessage with the same request", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const app = fakeApp({
          postMessage: () => {
            calls += 1;
            if (calls < 3) {
              return Promise.reject({
                code: "slack_webapi_rate_limited_error",
                retryAfter: 0,
              });
            }
            return Promise.resolve({ ok: true, channel: "C123", ts: "1" });
          },
          update: () => Promise.resolve({ ok: true }),
        });
        const web = makeWebClient(app, Duration.seconds(5), policy);

        // The public WebClient shape exposes `unknown` errors; tests treat a
        // provider failure as a defect so the assertion below stays simple.
        const result = yield* web.chat.postMessage(request).pipe(Effect.orDie);
        expect(result).toMatchObject({ ok: true });
        expect(calls).toBe(3);
      }),
    ));

  it("does not retry a postMessage that may already have succeeded", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const app = fakeApp({
          postMessage: () => {
            calls += 1;
            return Promise.reject({ status: 500 });
          },
          update: () => Promise.resolve({ ok: true }),
        });
        const web = makeWebClient(app, Duration.seconds(5), policy);

        yield* Effect.exit(web.chat.postMessage(request).pipe(Effect.orDie));
        expect(calls).toBe(1);
      }),
    ));

  it("retries a transient update", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        let calls = 0;
        const app = fakeApp({
          postMessage: () => Promise.resolve({ ok: true }),
          update: () => {
            calls += 1;
            if (calls === 1) return Promise.reject({ status: 503 });
            return Promise.resolve({ ok: true, channel: "C123", ts: "1" });
          },
        });
        const web = makeWebClient(app, Duration.seconds(5), policy);

        const result = yield* web.chat
          .update({ channel: "C123", ts: "1", blocks: [] })
          .pipe(Effect.orDie);
        expect(result).toMatchObject({ ok: true });
        expect(calls).toBe(2);
      }),
    ));
});
