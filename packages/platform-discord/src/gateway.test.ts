import { createServer } from "node:http";
import * as Discord from "dfx/types";
import { Effect, Fiber, Option, Redacted, Stream } from "effect";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "vite-plus/test";
import { GatewayService } from "./gateway";

class FakeWebSocket implements Socket.WebSocketLike {
  readyState = 0;
  readonly sent: Array<string> = [];
  readonly #listeners = new Map<string, Set<(event: Socket.WebSocketEvent) => void>>();

  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
  ): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
    if (type === "open") {
      this.readyState = 1;
      queueMicrotask(() => {
        listener({});
        this.#emit("message", {
          data: JSON.stringify({
            op: 10,
            d: { heartbeat_interval: 45_000 },
          }),
        });
      });
    }
  }

  removeEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
  ): void {
    this.#listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.readyState = 3;
    this.#emit("close", { code: 1000 });
  }

  /** Emits a raw gateway payload for tests that need a dispatch after READY. */
  emitDispatch(payload: unknown): void {
    this.#emit("message", { data: JSON.stringify(payload) });
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (typeof data !== "string") return;
    this.sent.push(data);
    const payload = JSON.parse(data) as { op: number };
    if (payload.op === 2) {
      this.#emit("message", {
        data: JSON.stringify({
          op: 0,
          s: 1,
          t: "READY",
          d: {
            v: 10,
            user: { id: "bot", username: "arona" },
            session_id: "session",
            resume_gateway_url: "wss://gateway.test",
            guilds: [],
          },
        }),
      });
    }
    if (payload.op === 1) {
      this.#emit("message", { data: JSON.stringify({ op: 11 }) });
    }
  }

  #emit(type: string, event: Socket.WebSocketEvent): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

const withGatewayApi = async (run: (apiBase: string) => Promise<void>): Promise<void> => {
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/gateway/bot")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          url: "wss://gateway.test",
          shards: 1,
          session_start_limit: {
            total: 1000,
            remaining: 1000,
            reset_after: 0,
            max_concurrency: 1,
          },
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No test port");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
};

describe("GatewayService", () => {
  it("resolves READY and forwards dispatches from dfx", async () => {
    await withGatewayApi(async (apiBase) => {
      const socket = new FakeWebSocket();

      const ready = await Effect.runPromise(
        Effect.gen(function* () {
          const gateway = yield* GatewayService;
          return yield* gateway.ready;
        }).pipe(
          Effect.provide(
            GatewayService.layerFetch({
              token: Redacted.make("token"),
              intents: 0,
              apiBase,
            }),
          ),
          Effect.provideService(Socket.WebSocketConstructor, () => socket),
          Effect.timeout("3 seconds"),
        ),
      );

      expect(ready.session_id).toBe("session");
      expect(socket.sent.some((frame) => (JSON.parse(frame) as { op: number }).op === 2)).toBe(
        true,
      );
    });
  });

  it("forwards dfx's typed dispatch union", async () => {
    await withGatewayApi(async (apiBase) => {
      const socket = new FakeWebSocket();

      const event = await Effect.runPromise(
        Effect.gen(function* () {
          const gateway = yield* GatewayService;
          yield* gateway.ready;
          const first = yield* gateway.events.pipe(
            Stream.take(1),
            Stream.runHead,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          socket.emitDispatch({
            op: Discord.GatewayOpcodes.Dispatch,
            s: 2,
            t: Discord.GatewayDispatchEvents.MessageCreate,
            d: {
              id: "message-1",
              channel_id: "channel-1",
              content: "hello",
              author: { id: "user-1", username: "arona" },
            },
          });
          return yield* Fiber.join(first);
        }).pipe(
          Effect.provide(
            GatewayService.layerFetch({
              token: Redacted.make("token"),
              intents: 0,
              apiBase,
            }),
          ),
          Effect.provideService(Socket.WebSocketConstructor, () => socket),
          Effect.timeout("3 seconds"),
        ),
      );

      expect(Option.getOrUndefined(event)?.t).toBe(Discord.GatewayDispatchEvents.MessageCreate);
    });
  });
});
