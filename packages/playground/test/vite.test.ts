import { Effect } from "effect";
import { resolve } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { close, interact, render, replay } from "../src/playground";
import { createPlayground } from "../src/server/vite";

const fixtures = resolve(import.meta.dirname, "fixtures");
const packages = resolve(import.meta.dirname, "../..");
const alias = {
  "@arona/core": resolve(packages, "core/src/index.ts"),
  "@arona/platform-discord": resolve(packages, "platform-discord/src/index.ts"),
  "@arona/platform-slack": resolve(packages, "platform-slack/src/index.ts"),
};

const fetchJson = (
  url: string,
  init?: RequestInit,
): Effect.Effect<{ readonly status: number; readonly body: unknown }> =>
  Effect.promise(() => fetch(url, init)).pipe(
    Effect.flatMap((response) =>
      Effect.promise(() => response.json()).pipe(
        Effect.map((body: unknown) => ({ status: response.status, body })),
      ),
    ),
  );

const record = (value: unknown): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object");
  }
  return { ...value };
};

const post = (url: string, body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
  headers: { "content-type": "application/json" },
});

describe("createPlayground", () => {
  it.effect(
    "reports a missing entry module",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          createPlayground({ root: fixtures, entry: "missing.ts", port: 0, alias }),
        );
        expect(error.code).toBe("playground/invalid-entry");
      }),
    30_000,
  );

  it.effect(
    "serves the UI, loads the entry through Vite SSR and exposes the API",
    () =>
      Effect.gen(function* () {
        const playground = yield* createPlayground({
          root: fixtures,
          entry: "components.ts",
          port: 0,
          alias,
        });

        yield* Effect.gen(function* () {
          expect(playground.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

          const info = yield* fetchJson(`${playground.url}/api/info`);
          expect(info.status).toBe(200);
          expect(record(info.body)["title"]).toBe("Playground fixture");

          const page = yield* Effect.promise(() => fetch(playground.url));
          expect(page.status).toBe(200);
          expect(yield* Effect.promise(() => page.text())).toContain("Arona playground");

          const script = yield* Effect.promise(() => fetch(`${playground.url}/main.ts`));
          expect(script.status).toBe(200);
          const scriptText = yield* Effect.promise(() => script.text());
          expect(scriptText).toContain("Arona playground");
          // The UI's types come from src/protocol; a type-only import must be
          // erased so the published ui folder does not need src.
          expect(scriptText).not.toContain("src/protocol");

          const styles = yield* Effect.promise(() => fetch(`${playground.url}/styles.css`));
          expect(styles.status).toBe(200);

          const rendered = yield* render(playground, { scenario: "counter" });
          expect(rendered.renders.map((platform) => platform.platform)).toEqual([
            "discord",
            "slack",
          ]);
          expect(rendered.renders[0]?.controls[0]?.label).toBe("+1");

          const interacted = yield* interact(playground, {
            scenario: "counter",
            platform: "discord",
            index: 0,
          });
          expect(interacted.entry.seq).toBe(1);

          const replayed = yield* replay(playground, {
            scenario: "counter",
            steps: [{ platform: "discord", index: 0, label: "+1" }],
          });
          expect(replayed.log).toHaveLength(1);

          const api = yield* fetchJson(
            `${playground.url}/api/render`,
            post(`${playground.url}/api/render`, { scenario: "counter" }),
          );
          expect(api.status).toBe(200);

          const problem = yield* fetchJson(
            `${playground.url}/api/render`,
            post(`${playground.url}/api/render`, { scenario: "missing" }),
          );
          expect(problem.status).toBe(404);
          expect(record(record(problem.body)["error"])["code"]).toBe(
            "playground/scenario-not-found",
          );
        }).pipe(Effect.ensuring(close(playground)));
      }),
    30_000,
  );
});
