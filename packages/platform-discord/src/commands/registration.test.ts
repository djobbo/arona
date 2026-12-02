import { createServer } from "node:http";
import { Effect, Option, Redacted } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { registerWorkerCommands } from "./registration";
import { DiscordRest } from "../rest";

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

const withServer = async (
  run: (apiBase: string, calls: Call[]) => Promise<void>,
): Promise<void> => {
  const calls: Call[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      calls.push({
        method: request.method ?? "GET",
        url: request.url ?? "",
        body,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([]));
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

describe("registerWorkerCommands", () => {
  it("bulk-sets global commands through dfx", async () => {
    await withServer(async (apiBase, calls) => {
      await Effect.runPromise(
        registerWorkerCommands({
          applicationId: "app",
          guildId: Option.none(),
          commands: [{ name: "counter", description: "Count", type: 1 }],
        }).pipe(Effect.provide(DiscordRest.layerFetch({ token: Redacted.make("token"), apiBase }))),
      );
      expect(calls[0]?.method).toBe("PUT");
      expect(calls[0]?.url).toBe("/applications/app/commands");
      expect(calls[0]?.body).toContain("counter");
    });
  });

  it("bulk-sets guild commands when a guild is given", async () => {
    await withServer(async (apiBase, calls) => {
      await Effect.runPromise(
        registerWorkerCommands({
          applicationId: "app",
          guildId: Option.some("guild"),
          commands: [{ name: "counter", description: "Count", type: 1 }],
        }).pipe(Effect.provide(DiscordRest.layerFetch({ token: Redacted.make("token"), apiBase }))),
      );
      expect(calls[0]?.method).toBe("PUT");
      expect(calls[0]?.url).toBe("/applications/app/guilds/guild/commands");
    });
  });
});
