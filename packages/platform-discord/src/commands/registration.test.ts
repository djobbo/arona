import { Effect, Layer, Option, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type * as HttpBody from "effect/http/HttpBody";
import { describe, expect, it } from "@effect/vitest";
import { registerWorkerCommands } from "./registration";
import { DiscordRest } from "../rest";

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

const bodyText = (body: HttpBody.HttpBody): string =>
  body._tag === "Uint8Array" ? (body.text ?? new TextDecoder().decode(body.body)) : "";

const fakeClient = (calls: Call[]): HttpClient.HttpClient =>
  HttpClient.make((request) => {
    calls.push({
      method: request.method,
      url: request.url,
      body: bodyText(request.body),
    });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });

const restLayer = (calls: Call[]) =>
  DiscordRest.layer({ token: Redacted.make("token"), apiBase: "http://discord.test" }).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeClient(calls))),
  );

describe("registerWorkerCommands", () => {
  it.effect("bulk-sets global commands through dfx", () =>
    Effect.gen(function* () {
      const calls: Call[] = [];
      yield* registerWorkerCommands({
        applicationId: "app",
        guildId: Option.none(),
        commands: [{ name: "counter", description: "Count", type: 1 }],
      }).pipe(Effect.provide(restLayer(calls)));

      expect(calls[0]?.method).toBe("PUT");
      expect(calls[0]?.url).toBe("http://discord.test/applications/app/commands");
      expect(calls[0]?.body).toContain("counter");
    }),
  );

  it.effect("bulk-sets guild commands when a guild is given", () =>
    Effect.gen(function* () {
      const calls: Call[] = [];
      yield* registerWorkerCommands({
        applicationId: "app",
        guildId: Option.some("guild"),
        commands: [{ name: "counter", description: "Count", type: 1 }],
      }).pipe(Effect.provide(restLayer(calls)));

      expect(calls[0]?.method).toBe("PUT");
      expect(calls[0]?.url).toBe("http://discord.test/applications/app/guilds/guild/commands");
    }),
  );
});
