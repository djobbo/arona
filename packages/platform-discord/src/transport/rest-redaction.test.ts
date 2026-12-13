import { Cause, Effect, Exit, Layer, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import { describe, expect, it } from "@effect/vitest";
import { DiscordRest, DiscordRestError } from "./rest";

const token = "SUPER-SECRET-INTERACTION-TOKEN";

const failingClient = HttpClient.make((request) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: "boom" }),
    }),
  ),
);

const restLayer = DiscordRest.layer({
  token: Redacted.make("bot-token"),
  apiBase: "http://discord.test",
}).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, failingClient)));

describe("Discord REST error redaction", () => {
  it.effect("does not retain an interaction token in the error cause", () =>
    Effect.gen(function* () {
      const rest = yield* DiscordRest;
      const exit = yield* rest
        .editOriginal("app", token, { content: "hello" })
        .pipe(Effect.exit, Effect.timeout("2 seconds"));

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(DiscordRestError);
        if (error instanceof DiscordRestError) {
          const cause = String(error.cause);
          expect(cause).not.toContain(token);
          expect(cause).toContain("/webhooks/app/<redacted>");
        }
      }
    }).pipe(Effect.provide(restLayer)),
  );

  it.effect("does not retain an interaction token from the callback path", () =>
    Effect.gen(function* () {
      const rest = yield* DiscordRest;
      const exit = yield* rest
        .createInteractionResponse("interaction", token, { type: 4 })
        .pipe(Effect.exit, Effect.timeout("2 seconds"));

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(DiscordRestError);
        if (error instanceof DiscordRestError) {
          const cause = String(error.cause);
          expect(cause).not.toContain(token);
          expect(cause).toContain("/interactions/interaction/<redacted>");
        }
      }
    }).pipe(Effect.provide(restLayer)),
  );
});
