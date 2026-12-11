import { Duration, Effect, Fiber, Layer, Option, Predicate, Redacted, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "@effect/vitest";
import { SocketModeClient } from "./socket-mode";
import { isSlackActionPayload } from "./types";
import { FakeSlackWebSocket, makeFakeWebSocketConstructor } from "./testing";

const connectionsClient: HttpClient.HttpClient = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify({ ok: true, url: "wss://fake.slack.test/link" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ),
  ),
);

const waitFor = (predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (predicate()) return;
      yield* Effect.sleep(Duration.millis(5));
    }
    return yield* Effect.die("condition was not met");
  });

const clientLayer = (
  socketLayer: Layer.Layer<Socket.WebSocketConstructor>,
  readyTimeout = Duration.seconds(5),
) =>
  SocketModeClient.layer({
    appToken: Redacted.make("xapp-test"),
    baseUrl: "http://slack.test",
    timeout: Duration.seconds(5),
    readyTimeout,
  }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, connectionsClient)),
    Layer.provide(socketLayer),
  );

describe("SocketModeClient", () => {
  it.live("acknowledges events and publishes them", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(client.events.pipe(Stream.take(1), Stream.runHead));
      yield* client.start;
      const socket = fake.sockets[0];
      expect(socket).toBeDefined();
      socket?.serverMessage({
        type: "events_api",
        envelope_id: "env-event",
        payload: {
          type: "event_callback",
          event: { type: "message", channel: "C1", ts: "1.2", text: "hi" },
        },
      });
      const head = yield* Fiber.join(received);
      expect(Option.getOrUndefined(head)?.type).toBe("message");
      expect(socket?.sent.some((frame) => frame.includes("env-event"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("publishes a block action and acknowledges it through the payload", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(
        client.interactions.pipe(Stream.take(1), Stream.runHead),
      );
      yield* client.start;
      const socket = fake.sockets[0];
      socket?.serverMessage({
        type: "interactive",
        envelope_id: "env-action",
        payload: {
          type: "block_actions",
          actions: [{ type: "button", action_id: "increment" }],
          user: { id: "U1", username: "tester" },
        },
      });
      const payload = Option.getOrUndefined(yield* Fiber.join(received));
      const actionId =
        payload !== undefined && isSlackActionPayload(payload)
          ? payload.action.action_id
          : undefined;
      expect(actionId).toBe("increment");
      if (payload !== undefined) yield* payload.ack;
      expect(socket?.sent.some((frame) => frame.includes("env-action"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("publishes a view submission and acknowledges it", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(
        client.interactions.pipe(Stream.take(1), Stream.runHead),
      );
      yield* client.start;
      const socket = fake.sockets[0];
      socket?.serverMessage({
        type: "interactive",
        envelope_id: "env-view",
        payload: {
          type: "view_submission",
          user: { id: "U1", username: "tester" },
          view: { id: "V1", callback_id: "modal-1", state: { values: {} } },
        },
      });
      const payload = Option.getOrUndefined(yield* Fiber.join(received));
      expect(payload !== undefined && Predicate.isTagged(payload, "view_submission")).toBe(true);
      if (payload !== undefined) yield* payload.ack;
      expect(socket?.sent.some((frame) => frame.includes("env-view"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("publishes a slash command and acknowledges it", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(
        client.interactions.pipe(Stream.take(1), Stream.runHead),
      );
      yield* client.start;
      const socket = fake.sockets[0];
      socket?.serverMessage({
        type: "slash_commands",
        envelope_id: "env-command",
        payload: {
          command: "/ping",
          text: "hello",
          trigger_id: "trigger-1",
        },
      });
      const payload = Option.getOrUndefined(yield* Fiber.join(received));
      expect(payload !== undefined && Predicate.isTagged(payload, "slash_command")).toBe(true);
      expect(
        payload !== undefined && Predicate.isTagged(payload, "slash_command")
          ? payload.command
          : undefined,
      ).toBe("/ping");
      if (payload !== undefined) yield* payload.ack;
      expect(socket?.sent.some((frame) => frame.includes("env-command"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("ignores a non-array actions field instead of dying", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(
        client.interactions.pipe(Stream.take(1), Stream.runHead),
      );
      yield* client.start;
      const socket = fake.sockets[0];
      socket?.serverMessage({
        type: "interactive",
        envelope_id: "env-bad",
        payload: {
          type: "block_actions",
          actions: "not-an-array",
          user: { id: "U1", username: "tester" },
        },
      });
      socket?.serverMessage({
        type: "interactive",
        envelope_id: "env-good",
        payload: {
          type: "block_actions",
          actions: [{ type: "button", action_id: "increment" }],
          user: { id: "U1", username: "tester" },
        },
      });
      const payload = Option.getOrUndefined(yield* Fiber.join(received));
      const actionId =
        payload !== undefined && isSlackActionPayload(payload)
          ? payload.action.action_id
          : undefined;
      expect(actionId).toBe("increment");
      expect(socket?.sent.some((frame) => frame.includes("env-bad"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("stops after a ready timeout and can start again", () => {
    let autoHello = false;
    const sockets: Array<FakeSlackWebSocket> = [];
    const socketLayer = Layer.succeed(
      Socket.WebSocketConstructor,
      (url: string): FakeSlackWebSocket => {
        const socket = new FakeSlackWebSocket(url, { autoHello });
        sockets.push(socket);
        return socket;
      },
    );

    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const error = yield* Effect.flip(client.start);
      expect(error.code).toBe("slack/socket-ready");

      autoHello = true;
      yield* client.start;
      expect(sockets.length).toBe(2);
      expect(sockets[1]?.readyState).toBe(1);
    }).pipe(Effect.provide(clientLayer(socketLayer, Duration.millis(20))));
  });

  it.live("ends event subscribers when stopped", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      yield* client.start;
      const waiting = yield* Effect.forkChild(client.events.pipe(Stream.runHead));
      yield* Effect.sleep(Duration.millis(10));
      yield* client.stop;
      const result = yield* Effect.timeoutOption(
        Fiber.join(waiting).pipe(Effect.exit),
        Duration.seconds(1),
      );
      expect(Option.isSome(result)).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });

  it.live("keeps the old socket live while a refresh replacement opens", () => {
    const fake = makeFakeWebSocketConstructor();
    return Effect.gen(function* () {
      const client = yield* SocketModeClient;
      const received = yield* Effect.forkChild(client.events.pipe(Stream.take(1), Stream.runHead));
      yield* client.start;
      const first = fake.sockets[0];
      expect(first).toBeDefined();
      first?.serverMessage({ type: "disconnect", reason: "refresh_requested" });
      yield* waitFor(() => fake.sockets.length === 2);
      expect(first?.readyState).toBe(1);

      first?.serverMessage({
        type: "events_api",
        envelope_id: "env-old",
        payload: {
          type: "event_callback",
          event: { type: "message", channel: "C1", ts: "1.2", text: "old socket" },
        },
      });
      const head = yield* Fiber.join(received);
      expect(Option.getOrUndefined(head)?.type).toBe("message");
      expect(first?.sent.some((frame) => frame.includes("env-old"))).toBe(true);
    }).pipe(Effect.provide(clientLayer(fake.layer)));
  });
});
