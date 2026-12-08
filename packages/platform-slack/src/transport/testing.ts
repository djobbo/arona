import { Layer } from "effect";
import * as Socket from "effect/socket/Socket";

/** A WebSocket a test can drive from the server side. */
export class FakeSlackWebSocket implements Socket.WebSocketLike {
  readyState = 0;
  readonly url: string;
  readonly sent: Array<string> = [];
  readonly #autoHello: boolean;
  closeCount = 0;
  readonly #listeners = new Map<string, Set<(event: Socket.WebSocketEvent) => void>>();

  constructor(url: string, options: { readonly autoHello?: boolean } = {}) {
    this.url = url;
    this.#autoHello = options.autoHello ?? true;
  }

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
        if (this.#autoHello) this.serverMessage({ type: "hello" });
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
    this.closeCount++;
    this.readyState = 3;
    this.#emit("close", { code: 1000 });
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (typeof data === "string") this.sent.push(data);
  }

  /** Sends a frame from the Slack side. */
  serverMessage(value: unknown): void {
    this.#emit("message", { data: JSON.stringify(value) });
  }

  /** Closes the socket from the Slack side. */
  serverClose(code = 1000): void {
    this.readyState = 3;
    this.#emit("close", { code });
  }

  #emit(type: "open" | "message" | "error" | "close", event: Socket.WebSocketEvent): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

/** A constructor that records every Socket Mode connection a test opens. */
export const makeFakeWebSocketConstructor = (
  options: { readonly autoHello?: boolean } = {},
): {
  readonly sockets: Array<FakeSlackWebSocket>;
  readonly layer: Layer.Layer<Socket.WebSocketConstructor>;
} => {
  const sockets: Array<FakeSlackWebSocket> = [];
  const constructor = (url: string): FakeSlackWebSocket => {
    const socket = new FakeSlackWebSocket(url, options);
    sockets.push(socket);
    return socket;
  };
  return {
    sockets,
    layer: Layer.succeed(Socket.WebSocketConstructor, constructor),
  };
};
