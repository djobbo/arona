import { Effect } from "effect";
import { HttpRouter } from "effect/http";
import { describe, expect, it } from "@effect/vitest";
import fixture from "./fixtures/components";
import { makeEngine, type EngineShape } from "../src/engine";
import { apiRoutes } from "../src/server/api";

interface App {
  readonly handler: (request: Request) => Promise<Response>;
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

const recordOf = (value: unknown): Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object");
  }
  return { ...value };
};

const arrayOf = (value: unknown): ReadonlyArray<unknown> => {
  if (!Array.isArray(value)) throw new Error("Expected a JSON array");
  return value;
};

const call = (
  app: App,
  method: string,
  path: string,
  body?: unknown,
): Effect.Effect<{ readonly status: number; readonly json: Readonly<Record<string, unknown>> }> =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      app.handler(
        new Request(`http://playground.test${path}`, {
          method,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(body === undefined ? {} : { headers: { "content-type": "application/json" } }),
        }),
      ),
    );
    const text = yield* Effect.promise(() => response.text());
    const json: unknown = text === "" ? {} : JSON.parse(text);
    return { status: response.status, json: recordOf(json) };
  });

const withApp = <A, E>(
  use: (app: App, engine: EngineShape) => Effect.Effect<A, E>,
): Effect.Effect<A, E | import("../src/errors").PlaygroundError> =>
  Effect.gen(function* () {
    const engine = yield* makeEngine(fixture);
    const app: App = HttpRouter.toWebHandler(apiRoutes(engine), { disableLogger: true });
    return yield* use(app, engine).pipe(
      Effect.ensuring(
        Effect.all([Effect.promise(() => app.dispose()), engine.release], {
          discard: true,
        }).pipe(Effect.ignore),
      ),
    );
  });

describe("playground API", () => {
  it.effect("lists scenarios", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const response = yield* call(app, "GET", "/api/info");
        expect(response.status).toBe(200);
        expect(response.json["title"]).toBe("Playground fixture");
        const scenarios = arrayOf(response.json["scenarios"]).map(recordOf);
        expect(scenarios.map((scenario) => scenario["id"])).toEqual(["counter", "discord-only"]);
        expect(scenarios[0]?.["platforms"]).toEqual(["discord", "slack"]);
      }),
    ),
  );

  it.effect("renders both panels and dispatches a control", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const rendered = yield* call(app, "POST", "/api/render", { scenario: "counter" });
        expect(rendered.status).toBe(200);
        const renders = arrayOf(rendered.json["renders"]).map(recordOf);
        expect(renders.map((render) => render["platform"])).toEqual(["discord", "slack"]);
        const discordControls = arrayOf(renders[0]?.["controls"]).map(recordOf);
        expect(discordControls[0]).toMatchObject({ index: 0, kind: "button", label: "+1" });

        const interacted = yield* call(app, "POST", "/api/interact", {
          scenario: "counter",
          platform: "discord",
          index: 0,
        });
        expect(interacted.status).toBe(200);
        expect(recordOf(interacted.json["entry"])).toMatchObject({
          seq: 1,
          platform: "discord",
          label: "+1",
          changed: true,
        });
        expect(arrayOf(interacted.json["log"])).toHaveLength(1);
      }),
    ),
  );

  it.effect("reads state for all platforms or one", () =>
    withApp((app) =>
      Effect.gen(function* () {
        yield* call(app, "POST", "/api/render", { scenario: "counter" });
        const all = yield* call(app, "GET", "/api/state?scenario=counter");
        expect(all.status).toBe(200);
        expect(arrayOf(all.json["states"])).toHaveLength(2);

        const slack = yield* call(app, "GET", "/api/state?scenario=counter&platform=slack");
        const states = arrayOf(slack.json["states"]).map(recordOf);
        expect(states).toHaveLength(1);
        expect(states[0]?.["platform"]).toBe("slack");
      }),
    ),
  );

  it.effect("replays a shared log", () =>
    withApp((app) =>
      Effect.gen(function* () {
        yield* call(app, "POST", "/api/render", { scenario: "counter" });
        yield* call(app, "POST", "/api/interact", {
          scenario: "counter",
          platform: "slack",
          index: 0,
        });
        const replayed = yield* call(app, "POST", "/api/replay", {
          scenario: "counter",
          steps: [{ platform: "slack", index: 0 }],
        });
        expect(replayed.status).toBe(200);
        expect(arrayOf(replayed.json["log"])).toHaveLength(1);
        const renders = arrayOf(replayed.json["renders"]).map(recordOf);
        expect(renders.map((render) => render["platform"])).toEqual(["discord", "slack"]);
      }),
    ),
  );

  it.effect("reports coded request errors with useful statuses", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const empty = yield* call(app, "POST", "/api/render", {});
        expect(empty.status).toBe(400);
        expect(recordOf(empty.json["error"])["code"]).toBe("playground/invalid-request");

        const unknown = yield* call(app, "POST", "/api/render", { scenario: "missing" });
        expect(unknown.status).toBe(404);
        expect(recordOf(unknown.json["error"])["code"]).toBe("playground/scenario-not-found");

        const notRendered = yield* call(app, "POST", "/api/interact", {
          scenario: "counter",
          platform: "discord",
          index: 0,
        });
        expect(notRendered.status).toBe(404);
        expect(recordOf(notRendered.json["error"])["code"]).toBe("playground/not-rendered");

        const stateWithoutScenario = yield* call(app, "GET", "/api/state");
        expect(stateWithoutScenario.status).toBe(400);
        expect(recordOf(stateWithoutScenario.json["error"])["code"]).toBe(
          "playground/invalid-request",
        );

        const noRoute = yield* call(app, "GET", "/api/nope");
        expect(noRoute.status).toBe(404);
      }),
    ),
  );

  it.effect("returns 400 for a body that is not JSON", () =>
    withApp((app) =>
      Effect.gen(function* () {
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request("http://playground.test/api/render", {
              method: "POST",
              body: "not json",
              headers: { "content-type": "application/json" },
            }),
          ),
        );
        expect(response.status).toBe(400);
      }),
    ),
  );
});
