import { createServer } from "node:http";
import { Cause, Effect, Exit, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { DiscordRest, DiscordRestError } from "./index";

interface Captured {
  readonly method: string;
  readonly url: string;
  readonly contentType: string;
  readonly body: string;
}

const withServer = async (
  run: (apiBase: string, calls: Captured[]) => Promise<void>,
): Promise<void> => {
  const calls: Captured[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      calls.push({
        method: request.method ?? "GET",
        url: request.url ?? "",
        contentType: String(request.headers["content-type"] ?? ""),
        body,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "message", channel_id: "channel" }));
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

const withRest = <A, E>(
  apiBase: string,
  effect: Effect.Effect<A, E, DiscordRest>,
): Effect.Effect<A, E> =>
  effect.pipe(Effect.provide(DiscordRest.layerFetch({ token: Redacted.make("token"), apiBase })));

describe("DiscordRest", () => {
  it("keeps Components V2 on webhook follow-ups and edits", async () => {
    await withServer(async (apiBase, calls) => {
      await Effect.runPromise(
        withRest(
          apiBase,
          Effect.gen(function* () {
            const rest = yield* DiscordRest;
            yield* rest.followUp("app", "token", {
              components: [{ type: 10, content: "hello" }],
              flags: 1 << 15,
            });
            yield* rest.editOriginal("app", "token", {
              components: [{ type: 10, content: "edited" }],
              flags: 1 << 15,
            });
          }),
        ),
      );

      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.url).toContain("/webhooks/app/token");
      expect(calls[0]?.url).toContain("wait=true");
      expect(calls[0]?.url).toContain("with_components=true");
      expect(calls[0]?.body).toContain('"type":10');

      expect(calls[1]?.method).toBe("PATCH");
      expect(calls[1]?.url).toContain("/webhooks/app/token/messages/@original");
      expect(calls[1]?.url).toContain("with_components=true");
    });
  });

  it("fails a call that exceeds the configured provider timeout", async () => {
    const server = createServer((_request, response) => {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "user" }));
      }, 250);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No test port");
    try {
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const rest = yield* DiscordRest;
          return yield* rest.getUser("user");
        }).pipe(
          Effect.provide(
            DiscordRest.layerFetch({
              token: Redacted.make("token"),
              apiBase: `http://127.0.0.1:${address.port}`,
              timeout: "25 millis",
            }),
          ),
        ),
      );

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        expect(error).toBeInstanceOf(DiscordRestError);
        if (error instanceof DiscordRestError) {
          expect(error.operation).toBe("getUser");
          expect(error.message).toContain("timed out");
        }
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });

  it("uploads interaction response files as multipart", async () => {
    await withServer(async (apiBase, calls) => {
      await Effect.runPromise(
        withRest(
          apiBase,
          Effect.gen(function* () {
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
          }),
        ),
      );

      const call = calls[0];
      expect(call?.method).toBe("POST");
      expect(call?.url).toBe("/interactions/interaction/token/callback?with_response=true");
      expect(call?.contentType).toContain("multipart/form-data");
      expect(call?.body).toContain('name="payload_json"');
      expect(call?.body).toContain('"attachments"');
      expect(call?.body).toContain('"filename":"hello.txt"');
      expect(call?.body).toContain('name="files[0]"');
      expect(call?.body).toContain('filename="hello.txt"');
    });
  });
});
