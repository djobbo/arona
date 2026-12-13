import { createHmac } from "node:crypto";
import { Deferred, Effect, Layer, Predicate, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { NodeCrypto } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { createSlackHttpHandler, verifySlackSignature } from "./http";
import { isSlackActionPayload } from "./types";

const secret = "test-signing-secret";
const now = 1_700_000_000_000;
const timestamp = String(Math.floor(now / 1000));

const signatureFor = (body: string, at = timestamp): string =>
  `v0=${createHmac("sha256", secret).update(`v0:${at}:${body}`).digest("hex")}`;

const mac = NodeCrypto.layerMac;

describe("Slack HTTP", () => {
  it.effect("verifies the v0 signature and rejects a stale timestamp", () =>
    Effect.gen(function* () {
      expect(
        yield* verifySlackSignature({
          signingSecret: secret,
          timestamp,
          signature: signatureFor("hello"),
          body: "hello",
          now,
        }),
      ).toBe(true);
      expect(
        yield* verifySlackSignature({
          signingSecret: secret,
          timestamp: String(Math.floor(now / 1000) - 3_600),
          signature: signatureFor("hello", String(Math.floor(now / 1000) - 3_600)),
          body: "hello",
          now,
        }),
      ).toBe(false);
      expect(
        yield* verifySlackSignature({
          signingSecret: secret,
          timestamp,
          signature: "v0=not-hex",
          body: "hello",
          now,
        }),
      ).toBe(false);
    }).pipe(Effect.provide(mac)),
  );

  it.effect("uses the Effect clock for signature freshness", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      expect(
        yield* verifySlackSignature({
          signingSecret: secret,
          timestamp,
          signature: signatureFor("hello"),
          body: "hello",
        }),
      ).toBe(true);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), mac))),
  );

  it.effect("answers url_verification and rejects an unsigned request", () =>
    Effect.gen(function* () {
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
      });
      const body = JSON.stringify({ type: "url_verification", challenge: "abc" });
      const verified = yield* handler({
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(verified.status).toBe(200);
      expect(verified.body).toBe("abc");

      const rejected = yield* handler({
        headers: { "content-type": "application/json" },
        body,
      });
      expect(rejected.status).toBe(401);
    }).pipe(Effect.provide(mac)),
  );

  it.effect("rejects an oversized body before signature verification", () =>
    Effect.gen(function* () {
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        maxBodyBytes: 16,
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": "v0=00",
        },
        body: "x".repeat(17),
      });
      expect(response.status).toBe(413);
    }).pipe(Effect.provide(mac)),
  );

  it.effect("parses a block action from a form-encoded interactivity request", () =>
    Effect.gen(function* () {
      const body = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          actions: [{ type: "button", action_id: "increment" }],
          user: { id: "U1", username: "tester" },
        }),
      }).toString();
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        onInteraction: (payload) =>
          Effect.succeed({
            ok: true,
            type: isSlackActionPayload(payload) ? payload.body.type : "other",
            action_id: isSlackActionPayload(payload) ? payload.action.action_id : undefined,
          }),
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        ok: true,
        type: "block_actions",
        action_id: "increment",
      });
    }).pipe(Effect.provide(mac)),
  );

  it.effect("ignores a block action whose actions field is not an array", () =>
    Effect.gen(function* () {
      let called = false;
      const body = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          actions: "not-an-array",
          user: { id: "U1", username: "tester" },
        }),
      }).toString();
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        onInteraction: () =>
          Effect.sync(() => {
            called = true;
            return { ok: true };
          }),
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(called).toBe(false);
    }).pipe(Effect.provide(mac)),
  );

  it.effect("detaches an Events API callback so Slack gets its 200 immediately", () =>
    Effect.gen(function* () {
      const received = yield* Deferred.make<string>();
      const body = JSON.stringify({
        type: "event_callback",
        event: { type: "message", channel: "C1", ts: "1.2", text: "hi" },
      });
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        onEvent: (event) => Deferred.succeed(received, event.type).pipe(Effect.asVoid),
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(yield* Deferred.await(received)).toBe("message");
    }).pipe(Effect.provide(mac)),
  );

  it.effect("parses a slash command from a form-encoded interactivity request", () =>
    Effect.gen(function* () {
      const body = new URLSearchParams({
        command: "/ping",
        text: "hello",
        trigger_id: "trigger-1",
        response_url: "https://hooks.slack.com/commands/1",
        user_id: "U1",
        channel_id: "C1",
      }).toString();
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        onInteraction: (payload) =>
          Effect.succeed(
            Predicate.isTagged(payload, "slash_command")
              ? { ok: true, command: payload.command, text: payload.text }
              : { ok: false },
          ),
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        ok: true,
        command: "/ping",
        text: "hello",
      });
    }).pipe(Effect.provide(mac)),
  );

  it.effect("parses a view submission from a JSON interactivity payload", () =>
    Effect.gen(function* () {
      const body = JSON.stringify({
        type: "view_submission",
        user: { id: "U1", username: "tester" },
        trigger_id: "trigger-1",
        view: {
          id: "V1",
          callback_id: "modal-1",
          state: { values: { input: { name: { type: "plain_text_input", value: "Ada" } } } },
        },
      });
      const handler = createSlackHttpHandler({
        signingSecret: Redacted.make(secret),
        now: () => now,
        onInteraction: (payload) =>
          Effect.succeed(
            Predicate.isTagged(payload, "view_submission")
              ? { ok: true, callback_id: payload.payload.callback_id }
              : { ok: false },
          ),
      });
      const response = yield* handler({
        headers: {
          "content-type": "application/json",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signatureFor(body),
        },
        body,
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ ok: true, callback_id: "modal-1" });
    }).pipe(Effect.provide(mac)),
  );
});
