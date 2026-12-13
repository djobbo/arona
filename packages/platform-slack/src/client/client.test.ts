import { PushTransport } from "@arona/core";
import { Effect, Layer, Redacted, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { NodeCrypto } from "@effect/platform-node";
import {
  slackTransportCapabilities,
  type SlackSocketTransport,
  type SlackWebApiShape,
} from "../transport";
import { makeFakeWebSocketConstructor } from "../transport/testing";
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  AronaClient,
  AronaSlackClient,
  AronaSlackHttpClient,
  type AronaClientShape,
  type AronaSlackHttpClientShape,
  type SlackMessageRootLike,
} from "./index";
import { fakeAction, fakeCommand, fakeViewSubmission } from "../testing";
import { SlackCommand } from "../commands/slack-command";

type Assert<T extends true> = T;
type _NoStop = Assert<"stop" extends keyof AronaClientShape ? false : true>;
type _NoWebClient = Assert<"webClient" extends keyof AronaClientShape ? false : true>;
type _NoHandleAction = Assert<"handleAction" extends keyof AronaClientShape ? false : true>;
type _HttpHasNoMessages = Assert<"messages" extends keyof AronaSlackHttpClientShape ? false : true>;
type _HttpHasNoStart = Assert<"start" extends keyof AronaSlackHttpClientShape ? false : true>;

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
};

const socketRuntime = Layer.merge(FetchHttpClient.layer, makeFakeWebSocketConstructor().layer);

const socketLayer = AronaSlackClient.layerSocketMode(options).pipe(Layer.provide(socketRuntime));

const secret = "test-signing-secret";
const now = 1_700_000_000_000;
const timestamp = String(Math.floor(now / 1000));

const signatureFor = (body: string): string =>
  `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;

const httpLayer = AronaSlackHttpClient.layerHttp({
  token: Redacted.make("xoxb-test"),
  signingSecret: Redacted.make(secret),
  now: () => now,
}).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(NodeCrypto.layerMac));

describe("AronaSlackClient", () => {
  it.effect("routes an action to the owning root", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      const facade = yield* AronaClient;
      expect(facade).toBe(slack);
      expect(slack.mode).toBe("socket");
      expect(slack.api).toBeDefined();
      expect(slack.capabilities.pushEvents).toBe(true);
      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);

      const { payload, acks } = fakeAction("increment");
      yield* slack.handleInteraction(payload);

      expect(listener).toHaveBeenCalledOnce();
      expect(acks).toHaveLength(0);
    }).pipe(Effect.provide(socketLayer)),
  );

  it.effect("routes a view submission to the owning root", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      const { root, listener } = fakeRoot("modal-1");
      slack.addRoot(root);

      const { payload, acks } = fakeViewSubmission("modal-1", {
        input: { name: { type: "plain_text_input", value: "Ada" } },
      });
      yield* slack.handleInteraction(payload);

      expect(listener).toHaveBeenCalledOnce();
      expect(acks).toHaveLength(0);
    }).pipe(Effect.provide(socketLayer)),
  );

  it.effect("routes a slash command to its handler", () => {
    const ran = vi.fn();
    const ping = SlackCommand.make("ping", { description: "Ping" }, () => Effect.sync(ran));
    const layer = AronaSlackClient.layerSocketMode({
      ...options,
      commands: [ping],
    }).pipe(
      Layer.provide(Layer.merge(FetchHttpClient.layer, makeFakeWebSocketConstructor().layer)),
    );

    return Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      const { payload, acks } = fakeCommand("ping", "hello");
      yield* slack.handleInteraction(payload);

      expect(ran).toHaveBeenCalledOnce();
      expect(acks).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("acknowledges a slash command with no handler", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      const { payload, acks } = fakeCommand("missing", "");
      yield* slack.handleInteraction(payload);

      expect(acks).toHaveLength(1);
    }).pipe(Effect.provide(socketLayer)),
  );

  it.effect("acknowledges an action that no root owns", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      slack.addRoot(fakeRoot("increment").root);

      const { payload, acks } = fakeAction("missing");
      yield* slack.handleInteraction(payload);

      expect(acks).toHaveLength(1);
    }).pipe(Effect.provide(socketLayer)),
  );

  it.effect("removes a root by id", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);
      slack.removeInteractionListener(root.uuid);

      const { payload } = fakeAction("increment");
      yield* slack.handleInteraction(payload);

      expect(listener).not.toHaveBeenCalled();
    }).pipe(Effect.provide(socketLayer)),
  );

  it.effect("builds from an injected transport without a runtime socket", () => {
    const api: SlackWebApiShape = {
      call: () => Effect.succeed({ ok: true }),
      chat: {
        postMessage: (request) => Effect.succeed({ ok: true, ...request }),
        update: (request) => Effect.succeed({ ok: true, ...request }),
      },
      views: {
        open: (request) => Effect.succeed({ ok: true, ...request }),
      },
    };
    const transport: SlackSocketTransport = {
      mode: "socket",
      capabilities: slackTransportCapabilities.socket,
      api,
      events: Stream.empty,
      messages: Stream.empty,
      interactions: Stream.empty,
      start: Effect.void,
      stop: Effect.void,
    };

    return Effect.gen(function* () {
      const slack = yield* AronaSlackClient;
      expect(slack.mode).toBe("socket");
      expect(slack.api).toBe(api);
    }).pipe(
      Effect.provide(
        AronaSlackClient.layerFromTransport().pipe(
          Layer.provide(
            Layer.succeed(PushTransport<SlackSocketTransport>("slack.socket"), transport),
          ),
        ),
      ),
    );
  });
});

describe("AronaSlackHttpClient", () => {
  it.effect("routes a signed block action from an HTTP request", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackHttpClient;
      const facade = yield* AronaClient;
      expect(facade).toBe(slack);
      expect(slack.mode).toBe("http");
      expect(slack.capabilities.requestInteractions).toBe(true);

      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);

      const body = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          actions: [{ type: "button", action_id: "increment" }],
          user: { id: "U1", username: "tester" },
        }),
      }).toString();

      const response = yield* slack.handler({
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });

      expect(response.status).toBe(200);
      expect(listener).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(httpLayer)),
  );

  it.effect("rejects an unsigned request before routing it", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackHttpClient;
      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);

      const response = yield* slack.handler({
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "payload=%7B%7D",
      });

      expect(response.status).toBe(401);
      expect(listener).not.toHaveBeenCalled();
    }).pipe(Effect.provide(httpLayer)),
  );

  const signedAction = (triggerId: string) => {
    const body = new URLSearchParams({
      payload: JSON.stringify({
        type: "block_actions",
        actions: [{ type: "button", action_id: "increment" }],
        user: { id: "U1", username: "tester" },
        trigger_id: triggerId,
      }),
    }).toString();
    return {
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signatureFor(body),
      },
    };
  };

  it.effect("runs a retried interaction once", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackHttpClient;
      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);

      const request = signedAction("retry-trigger");
      const first = yield* slack.handler(request);
      const retry = yield* slack.handler(request);

      expect(first.status).toBe(200);
      expect(retry.status).toBe(200);
      expect(listener).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(httpLayer)),
  );

  it.effect("runs two distinct actions separately", () =>
    Effect.gen(function* () {
      const slack = yield* AronaSlackHttpClient;
      const { root, listener } = fakeRoot("increment");
      slack.addRoot(root);

      yield* slack.handler(signedAction("first-trigger"));
      yield* slack.handler(signedAction("second-trigger"));

      expect(listener).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(httpLayer)),
  );
});
