import { Cause, Effect, Exit, Layer, Option, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { describe, expect, it } from "@effect/vitest";
import { DiscordRest, DiscordRestError } from "./rest";

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly contentType: string;
  readonly body: string;
}

const bodyText = (body: HttpBody.HttpBody): string => {
  if (body._tag === "Uint8Array") return body.text ?? new TextDecoder().decode(body.body);
  if (body._tag === "FormData") {
    return [...body.formData.entries()]
      .map(([name, value]) => {
        if (typeof value === "string") return `name="${name}" ${value}`;
        return `name="${name}" filename="${value.name}"`;
      })
      .join(" ");
  }
  return "";
};

const fakeClient = (
  calls: Captured[],
  response: unknown = { id: "message", channel_id: "channel" },
) =>
  HttpClient.make((request) => {
    calls.push({
      method: request.method,
      url: Option.getOrUndefined(HttpClientRequest.toUrl(request))?.toString() ?? request.url,
      contentType:
        request.body._tag === "FormData"
          ? "multipart/form-data"
          : String(request.headers["content-type"] ?? ""),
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

const restLayer = (client: HttpClient.HttpClient) =>
  DiscordRest.layer({ token: Redacted.make("token"), apiBase: "http://discord.test" }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
  );

describe("DiscordRest", () => {
  it.effect("keeps Components V2 on webhook follow-ups and edits", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      yield* Effect.gen(function* () {
        const rest = yield* DiscordRest;
        yield* rest.followUp("app", "token", {
          components: [{ type: 10, content: "hello" }],
          flags: 1 << 15,
        });
        yield* rest.editOriginal("app", "token", {
          components: [{ type: 10, content: "edited" }],
          flags: 1 << 15,
        });
      }).pipe(Effect.provide(restLayer(fakeClient(calls))));

      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url).toContain("/webhooks/app/token");
      expect(calls[0]?.url).toContain("wait=true");
      expect(calls[0]?.url).toContain("with_components=true");
      expect(calls[0]?.body).toContain('"type":10');

      expect(calls[1]?.method).toBe("PATCH");
      expect(calls[1]?.url).toContain("/webhooks/app/token/messages/@original");
      expect(calls[1]?.url).toContain("with_components=true");
    }),
  );

  it.live("fails a call that exceeds the configured provider timeout", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      const exit = yield* Effect.exit(
        Effect.gen(function* () {
          const rest = yield* DiscordRest;
          return yield* rest.getUser("user");
        }).pipe(
          Effect.provide(
            DiscordRest.layer({
              token: Redacted.make("token"),
              apiBase: "http://discord.test",
              timeout: "25 millis",
            }).pipe(
              Layer.provide(
                Layer.succeed(
                  HttpClient.HttpClient,
                  HttpClient.make(() => Effect.never),
                ),
              ),
            ),
          ),
        ),
      );

      expect(calls).toHaveLength(0);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(DiscordRestError);
        if (error instanceof DiscordRestError) {
          expect(error.operation).toBe("getUser");
          expect(error.message).toContain("timed out");
        }
      }
    }),
  );

  it.effect("uploads interaction response files as multipart", () =>
    Effect.gen(function* () {
      const calls: Captured[] = [];
      yield* Effect.gen(function* () {
        const rest = yield* DiscordRest;
        yield* rest.createInteractionResponse(
          "interaction",
          "token",
          {
            type: 4,
            data: {
              content: "hello",
              files: [{ name: "hello.txt", data: new Uint8Array([104, 105]) }],
            },
          },
          true,
        );
      }).pipe(Effect.provide(restLayer(fakeClient(calls))));

      const call = calls[0];
      expect(call?.method).toBe("POST");
      expect(call?.url).toBe(
        "http://discord.test/interactions/interaction/token/callback?with_response=true",
      );
      expect(call?.contentType).toContain("multipart/form-data");
      expect(call?.body).toContain('name="payload_json"');
      expect(call?.body).toContain('name="files[0]"');
      expect(call?.body).toContain('filename="hello.txt"');
    }),
  );
});
