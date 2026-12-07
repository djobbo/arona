import { createServer } from "node:http";
import { Duration, Effect, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import { describe, expect, it } from "vite-plus/test";
import { SlackError } from "./errors";
import { SlackTimeout, SlackWebApi } from "./web-api";

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly contentType: string;
  readonly body: string;
}

const withServer = async (
  response: unknown,
  run: (apiBase: string, calls: Captured[]) => Promise<void>,
): Promise<void> => {
  const calls: Captured[] = [];
  const server = createServer((request, res) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      calls.push({
        method: request.method ?? "GET",
        url: request.url ?? "",
        authorization: String(request.headers.authorization ?? ""),
        contentType: String(request.headers["content-type"] ?? ""),
        body,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(response));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No test port");
  try {
    await run(`http://127.0.0.1:${address.port}`, calls);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
};

describe("SlackWebApi", () => {
  it("posts Block Kit as a bearer-authenticated form body", async () => {
    await withServer({ ok: true, channel: "C1", ts: "123.456" }, async (apiBase, calls) => {
      const response = await Effect.runPromise(
        Effect.gen(function* () {
          const api = yield* SlackWebApi;
          return yield* api.chat.postMessage({
            channel: "C1",
            thread_ts: "111.222",
            blocks: [{ type: "section" }],
            text: "hello",
          });
        }).pipe(
          Effect.provide(
            SlackWebApi.layerFetch({
              token: Redacted.make("xoxb-test"),
              baseUrl: apiBase,
              timeout: Duration.seconds(5),
            }),
          ),
        ),
      );

      expect(response).toMatchObject({ ok: true, channel: "C1", ts: "123.456" });
      expect(calls[0]?.authorization).toBe("Bearer xoxb-test");
      expect(calls[0]?.contentType).toContain("application/x-www-form-urlencoded");
      expect(calls[0]?.url).toBe("/chat.postMessage");
      expect(calls[0]?.body).toContain("channel=C1");
      expect(calls[0]?.body).toContain("thread_ts=111.222");
      expect(calls[0]?.body).toContain("text=hello");
    });
  });

  it("maps a Slack error envelope to a coded SlackError", async () => {
    await withServer({ ok: false, error: "channel_not_found" }, async (apiBase) => {
      const error = await Effect.runPromise(
        Effect.gen(function* () {
          const api = yield* SlackWebApi;
          return yield* api.chat.update({
            channel: "missing",
            ts: "123.456",
            blocks: [{ type: "section" }],
          });
        }).pipe(
          Effect.provide(
            SlackWebApi.layerFetch({
              token: Redacted.make("xoxb-test"),
              baseUrl: apiBase,
              timeout: Duration.seconds(5),
            }),
          ),
          Effect.flip,
        ),
      );

      expect(error).toBeInstanceOf(SlackError);
      expect(error.code).toBe("slack/channel_not_found");
      expect(error.retryable).toBe(false);
    });
  });

  it("uses SlackTimeout when no explicit timeout is configured", async () => {
    const hanging = Layer.succeed(HttpClient.HttpClient, {
      execute: () => Effect.never,
    } as unknown as HttpClient.HttpClient);

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.call("chat.postMessage", { channel: "C1" });
      }).pipe(
        Effect.provide(
          SlackWebApi.layer({ token: Redacted.make("xoxb-test") }).pipe(Layer.provide(hanging)),
        ),
        Effect.provideService(SlackTimeout, Duration.millis(10)),
        Effect.flip,
      ),
    );

    expect(error).toBeInstanceOf(SlackError);
    expect(error.code).toBe("slack/timeout");
  });
});
