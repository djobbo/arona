import { Reliability } from "@arona/core";
import { Clock, Duration, Effect, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { describe, expect, it } from "@effect/vitest";
import { SlackError } from "./errors";
import { SlackTimeout, SlackWebApi } from "./web-api";

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly contentType: string;
  readonly body: string;
}

const bodyText = (body: HttpBody.HttpBody): string =>
  body._tag === "Uint8Array" ? (body.text ?? new TextDecoder().decode(body.body)) : "";

const fakeClient = (response: unknown, calls: Captured[]): HttpClient.HttpClient =>
  HttpClient.make((request) => {
    calls.push({
      method: request.method,
      url: request.url,
      authorization: String(request.headers["authorization"] ?? ""),
      contentType: String(request.headers["content-type"] ?? ""),
      body: bodyText(request.body),
    });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });

const apiLayer = (response: unknown, calls: Captured[]) =>
  SlackWebApi.layer({
    token: Redacted.make("xoxb-test"),
    baseUrl: "http://slack.test",
    timeout: Duration.seconds(5),
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeClient(response, calls))));

describe("SlackWebApi", () => {
  it.effect("posts Block Kit as a bearer-authenticated form body", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const response = yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.chat.postMessage({
          channel: "C1",
          thread_ts: "111.222",
          blocks: [{ type: "section" }],
          text: "hello",
        });
      }).pipe(Effect.provide(apiLayer({ ok: true, channel: "C1", ts: "123.456" }, calls)));

      expect(response).toMatchObject({ ok: true, channel: "C1", ts: "123.456" });
      expect(calls[0]?.authorization).toBe("Bearer xoxb-test");
      expect(calls[0]?.contentType).toContain("application/x-www-form-urlencoded");
      expect(calls[0]?.url).toBe("http://slack.test/chat.postMessage");
      expect(calls[0]?.body).toContain("channel=C1");
      expect(calls[0]?.body).toContain("thread_ts=111.222");
      expect(calls[0]?.body).toContain("text=hello");
    }),
  );

  it.effect("maps a Slack error envelope to a coded SlackError", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const error = yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.chat.update({
          channel: "missing",
          ts: "123.456",
          blocks: [{ type: "section" }],
        });
      }).pipe(
        Effect.provide(apiLayer({ ok: false, error: "channel_not_found" }, calls)),
        Effect.flip,
      );

      expect(error).toBeInstanceOf(SlackError);
      expect(error.code).toBe("slack/channel_not_found");
      expect(error.retryable).toBe(false);
    }),
  );

  it.live("uses SlackTimeout when no explicit timeout is configured", () =>
    Effect.gen(function* () {
      const hanging = Layer.succeed(HttpClient.HttpClient, {
        execute: () => Effect.never,
      } as unknown as HttpClient.HttpClient);

      const error = yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.call("chat.postMessage", { channel: "C1" });
      }).pipe(
        Effect.provide(
          SlackWebApi.layer({ token: Redacted.make("xoxb-test") }).pipe(Layer.provide(hanging)),
        ),
        Effect.provideService(SlackTimeout, Duration.millis(10)),
        Effect.flip,
      );

      expect(error).toBeInstanceOf(SlackError);
      expect(error.code).toBe("slack/timeout");
    }),
  );
});

describe("SlackWebApi retries", () => {
  interface Scripted {
    readonly status: number;
    readonly body: unknown;
    readonly headers?: Readonly<Record<string, string>> | undefined;
  }

  const scriptedClient = (
    script: ReadonlyArray<Scripted>,
    calls: string[],
  ): HttpClient.HttpClient =>
    HttpClient.make((request) => {
      const index = calls.length;
      calls.push(request.url);
      const next = script[Math.min(index, script.length - 1)] ?? {
        status: 200,
        body: { ok: true },
      };
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(next.body), {
            status: next.status,
            headers: { "content-type": "application/json", ...next.headers },
          }),
        ),
      );
    });

  const retry: Reliability.RetryPolicy = {
    maxAttempts: 3,
    baseDelay: Duration.millis(1),
    maxDelay: Duration.millis(5),
    factor: 2,
    jitter: 0,
  };

  const layer = (script: ReadonlyArray<Scripted>, calls: string[]) =>
    SlackWebApi.layer({
      token: Redacted.make("xoxb-test"),
      baseUrl: "http://slack.test",
      timeout: Duration.seconds(5),
      retry,
    }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, scriptedClient(script, calls))));

  it.live("waits the provider retry-after and reuses the postMessage request", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const started = yield* Clock.currentTimeMillis;
      const response = yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.chat.postMessage({ channel: "C1", blocks: [{ type: "section" }] });
      }).pipe(
        Effect.provide(
          layer(
            [
              {
                status: 429,
                body: { ok: false, error: "ratelimited" },
                headers: { "retry-after": "0.02" },
              },
              {
                status: 429,
                body: { ok: false, error: "ratelimited" },
                headers: { "retry-after": "0.02" },
              },
              { status: 200, body: { ok: true, channel: "C1", ts: "1" } },
            ],
            calls,
          ),
        ),
      );
      const elapsed = (yield* Clock.currentTimeMillis) - started;

      expect(response).toMatchObject({ ok: true, ts: "1" });
      expect(calls).toHaveLength(3);
      expect(elapsed).toBeGreaterThanOrEqual(30);
    }),
  );

  it.live("does not retry a postMessage that may already have been delivered", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.chat.postMessage({ channel: "C1", blocks: [{ type: "section" }] });
      }).pipe(
        Effect.provide(layer([{ status: 503, body: { ok: false, error: "fatal_error" } }], calls)),
        Effect.exit,
      );

      expect(calls).toHaveLength(1);
    }),
  );

  it.live("retries a transient update", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const response = yield* Effect.gen(function* () {
        const api = yield* SlackWebApi;
        return yield* api.chat.update({
          channel: "C1",
          ts: "1",
          blocks: [{ type: "section" }],
        });
      }).pipe(
        Effect.provide(
          layer(
            [
              { status: 503, body: { ok: false, error: "fatal_error" } },
              { status: 200, body: { ok: true, channel: "C1", ts: "1" } },
            ],
            calls,
          ),
        ),
      );

      expect(response).toMatchObject({ ok: true });
      expect(calls).toHaveLength(2);
    }),
  );
});
