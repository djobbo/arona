import { Effect, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { describe, expect, it } from "@effect/vitest";
import { FakeGoogleChatTransport } from "./fake";
import { makeGoogleChatHttpTransport } from "./http";
import { GoogleChatTransportError } from "./errors";

const payload = {
  cardsV2: [
    {
      cardId: "card-1",
      card: { sections: [{ widgets: [{ textParagraph: { text: "hello" } }] }] },
    },
  ],
};

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly authorization: string;
  readonly params: ReadonlyArray<readonly [string, string | Redacted.Redacted<string>]>;
  readonly body: string;
}

const param = (call: Captured | undefined, name: string): string =>
  String(call?.params.find(([key]) => key === name)?.[1] ?? "");

const bodyText = (body: HttpBody.HttpBody): string => {
  if ("text" in body && typeof body.text === "string") return body.text;
  if ("body" in body && body.body instanceof Uint8Array) {
    return new TextDecoder().decode(body.body);
  }
  return "";
};

const fakeClient = (status: number, calls: Captured[]): HttpClient.HttpClient =>
  HttpClient.make((request) => {
    calls.push({
      method: request.method,
      url: request.url,
      authorization: String(request.headers["authorization"] ?? ""),
      params: request.urlParams.params,
      body: bodyText(request.body),
    });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          JSON.stringify({
            name: "spaces/S1/messages/msg-1",
            space: "spaces/S1",
            cardsV2: payload.cardsV2,
          }),
          { status, headers: { "content-type": "application/json" } },
        ),
      ),
    );
  });

describe("FakeGoogleChatTransport", () => {
  it.effect("returns deterministic message names and records edits", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport();
      const created = yield* transport.send({ space: "spaces/S1", message: payload });
      const updated = yield* transport.update({
        messageName: created.name,
        message: payload,
      });

      expect(created.name).toBe("spaces/S1/messages/msg-1");
      expect(updated.name).toBe(created.name);
      expect(transport.sent).toHaveLength(1);
      expect(transport.updated).toHaveLength(1);
    }),
  );

  it.effect("increments message names per send", () =>
    Effect.gen(function* () {
      const transport = new FakeGoogleChatTransport({ idPrefix: "out" });
      const first = yield* transport.send({ space: "spaces/S1", message: payload });
      const second = yield* transport.send({ space: "spaces/S2", message: payload });

      expect(first.name).toBe("spaces/S1/messages/out-1");
      expect(second.name).toBe("spaces/S2/messages/out-2");
    }),
  );
});

describe("GoogleChatHttpTransport", () => {
  it.effect("posts a bearer-authenticated Cards v2 message", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const transport = makeGoogleChatHttpTransport({
        token: Redacted.make("token"),
        baseUrl: "http://google.test/v1/",
        http: fakeClient(200, calls),
      });

      const message = yield* transport.send({
        space: "spaces/S1",
        message: payload,
        thread: { name: "spaces/S1/threads/T1" },
        messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD",
      });

      expect(message.name).toBe("spaces/S1/messages/msg-1");
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.authorization).toBe("Bearer token");
      const url = new URL(calls[0]?.url ?? "");
      expect(url.origin + url.pathname).toBe("http://google.test/v1/spaces/S1/messages");
      expect(param(calls[0], "messageReplyOption")).toBe("REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
      expect(calls[0]?.body).toContain('"cardsV2"');
      expect(calls[0]?.body).toContain('"thread"');
      expect(calls[0]?.body).toContain("spaces/S1/threads/T1");
      expect(calls[0]?.body).toContain('"hello"');
    }),
  );

  it.effect("patches a message with the cards and text update mask", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const transport = makeGoogleChatHttpTransport({
        token: Redacted.make("token"),
        baseUrl: "http://google.test/v1",
        http: fakeClient(200, calls),
      });

      yield* transport.update({
        messageName: "spaces/S1/messages/msg-1",
        message: payload,
      });

      expect(calls[0]?.method).toBe("PATCH");
      const url = new URL(calls[0]?.url ?? "");
      expect(url.pathname).toBe("/v1/spaces/S1/messages/msg-1");
      expect(param(calls[0], "updateMask")).toBe("cardsV2,text");
      expect(calls[0]?.authorization).toBe("Bearer token");
    }),
  );

  it.effect("maps an authentication failure to a coded transport error", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const transport = makeGoogleChatHttpTransport({
        token: Redacted.make("expired"),
        baseUrl: "http://google.test/v1",
        http: fakeClient(401, calls),
      });

      const error = yield* Effect.flip(transport.send({ space: "spaces/S1", message: payload }));

      expect(error).toBeInstanceOf(GoogleChatTransportError);
      expect(error.code).toBe("google-chat/auth");
      expect(error.retryable).toBe(false);
    }),
  );
});
