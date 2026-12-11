import { Clock, Effect, Layer, Option, Schema, Scope } from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { HttpClientError, HttpServerError } from "effect/http";
import { describe, expect, it } from "@effect/vitest";
import { InspectorStore, makeMemoryStore } from "./store";
import { routes, type HttpRoutesOptions } from "./http";
import { InspectorEvent } from "./schema";

interface Reply {
  readonly status: number;
  readonly text: string;
  readonly headers: Headers.Headers;
}

const call = <E>(
  handler: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >,
  path: string,
): Effect.Effect<Reply, E | HttpClientError.HttpClientError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const request = HttpServerRequest.fromWeb(new Request(`http://localhost${path}`));
      const response = yield* handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      );
      const text = yield* HttpServerResponse.toClientResponse(response).text;
      return { status: response.status, text, headers: response.headers };
    }),
  );

const header = (headers: Headers.Headers, name: string): string | undefined =>
  Option.getOrUndefined(Headers.get(name)(headers));

const decodeJson = <A>(schema: Schema.Codec<A, unknown, never>, text: string): A =>
  Schema.decodeSync(Schema.fromJsonString(schema))(text);

const EventPage = Schema.Struct({
  items: Schema.Array(InspectorEvent),
  total: Schema.Finite,
  offset: Schema.Finite,
  limit: Schema.Finite,
});

const SessionPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      eventCount: Schema.Finite,
      errorCount: Schema.Finite,
    }),
  ),
  total: Schema.Finite,
  offset: Schema.Finite,
  limit: Schema.Finite,
});

const ErrorGroups = Schema.Array(
  Schema.Struct({
    code: Schema.String,
    count: Schema.Finite,
    sessions: Schema.Finite,
  }),
);

const Latency = Schema.Struct({
  count: Schema.Finite,
  p50: Schema.optional(Schema.Finite),
  p95: Schema.optional(Schema.Finite),
});

const Alerts = Schema.Array(
  Schema.Struct({
    ruleId: Schema.String,
    kind: Schema.String,
    message: Schema.String,
  }),
);

const Health = Schema.Struct({
  ok: Schema.Boolean,
  service: Schema.String,
  events: Schema.Finite,
  sessions: Schema.Finite,
  capacity: Schema.Finite,
});

const seed = (store: InspectorStore["Service"], now: number): Effect.Effect<void, never> =>
  Effect.gen(function* () {
    yield* store.record({
      kind: "interaction",
      sessionId: "s1",
      component: "Counter",
      platform: "discord",
      timestamp: now - 2_000,
      durationMs: 12,
      payload: { prompt: "hello", token: "super-secret-token" },
    });
    yield* store.record({
      kind: "render",
      sessionId: "s1",
      component: "Counter",
      platform: "discord",
      timestamp: now - 1_500,
      durationMs: 24,
    });
    yield* store.record({
      kind: "error",
      sessionId: "s1",
      component: "Counter",
      platform: "discord",
      errorCode: "render/failed",
      timestamp: now - 1_000,
      message: "render failed",
    });
    yield* store.record({
      kind: "interaction",
      sessionId: "s2",
      component: "Menu",
      platform: "slack",
      timestamp: now - 500,
      durationMs: 48,
    });
  }).pipe(Effect.orDie);

const withApp = <A, E>(
  effect: (
    handler: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      HttpServerError.HttpServerError,
      HttpServerRequest.HttpServerRequest | Scope.Scope
    >,
  ) => Effect.Effect<A, E>,
  options: HttpRoutesOptions = {},
): Effect.Effect<A, E, Scope.Scope> =>
  Effect.gen(function* () {
    const store = yield* makeMemoryStore({ capacity: 200 });
    const now = yield* Clock.currentTimeMillis;
    yield* seed(store, now);
    const app = HttpRouter.provideRequest(Layer.succeed(InspectorStore, store))(routes(options));
    const handler = yield* HttpRouter.toHttpEffect(app);
    return yield* effect(handler);
  }).pipe(Effect.orDie);

describe("inspector HTTP routes", () => {
  it.effect("serves the HTML dashboard, CSS and JavaScript", () =>
    withApp((handler) =>
      Effect.gen(function* () {
        const dashboard = yield* call(handler, "/");
        expect(dashboard.status).toBe(200);
        expect(header(dashboard.headers, "content-type")).toContain("text/html");
        expect(dashboard.text).toContain("Arona Inspector");
        expect(dashboard.text).toContain("Recent sessions");
        expect(dashboard.text).toContain("/assets/inspector.js");
        expect(header(dashboard.headers, "content-security-policy")).toContain(
          "default-src 'none'",
        );

        const alias = yield* call(handler, "/dashboard");
        expect(alias.status).toBe(200);
        expect(alias.text).toContain("Arona Inspector");

        const css = yield* call(handler, "/assets/inspector.css");
        expect(css.status).toBe(200);
        expect(header(css.headers, "content-type")).toContain("text/css");

        const js = yield* call(handler, "/assets/inspector.js");
        expect(js.status).toBe(200);
        expect(header(js.headers, "content-type")).toContain("text/javascript");
      }),
    ),
  );

  it.effect("serves health and event pages with filters", () =>
    withApp((handler) =>
      Effect.gen(function* () {
        const health = yield* call(handler, "/api/health");
        const parsedHealth = decodeJson(Health, health.text);
        expect(parsedHealth.ok).toBe(true);
        expect(parsedHealth.events).toBe(4);
        expect(parsedHealth.sessions).toBe(2);

        const bySession = yield* call(handler, "/api/events?session=s1&order=oldest");
        const sessionPage = decodeJson(EventPage, bySession.text);
        expect(sessionPage.total).toBe(3);
        expect(sessionPage.items.map((entry) => entry.sessionId)).toEqual(["s1", "s1", "s1"]);

        const byKind = yield* call(handler, "/api/events?kind=error");
        expect(decodeJson(EventPage, byKind.text).total).toBe(1);

        const byError = yield* call(handler, "/api/events?error=render%2Ffailed");
        expect(decodeJson(EventPage, byError.text).total).toBe(1);

        const byPlatform = yield* call(handler, "/api/events?platform=slack");
        expect(decodeJson(EventPage, byPlatform.text).total).toBe(1);

        const invalid = yield* call(handler, "/api/events?limit=not-a-number");
        expect(invalid.status).toBe(400);
      }),
    ),
  );

  it.effect("serves one event and hides secrets in the replay payload", () =>
    withApp((handler) =>
      Effect.gen(function* () {
        const listing = yield* call(handler, "/api/events?kind=interaction&session=s1");
        const page = decodeJson(EventPage, listing.text);
        const id = page.items[0]?.id;
        expect(id).toBeDefined();
        if (id === undefined) return;

        const event = yield* call(handler, `/api/events/${id}`);
        expect(event.status).toBe(200);
        expect(event.text).toContain(id);
        expect(event.text).not.toContain("super-secret-token");
        expect(event.text).toContain("[REDACTED]");

        const missing = yield* call(handler, "/api/events/missing");
        expect(missing.status).toBe(404);
      }),
    ),
  );

  it.effect("serves sessions, session timelines, errors and latency", () =>
    withApp((handler) =>
      Effect.gen(function* () {
        const sessions = yield* call(handler, "/api/sessions?platform=discord");
        const page = decodeJson(SessionPage, sessions.text);
        expect(page.total).toBe(1);
        expect(page.items[0]?.sessionId).toBe("s1");
        expect(page.items[0]?.eventCount).toBe(3);

        const timeline = yield* call(handler, "/api/sessions/s1?order=oldest");
        const events = decodeJson(
          Schema.Struct({ sessionId: Schema.String, events: EventPage }),
          timeline.text,
        );
        expect(events.events.total).toBe(3);
        expect(events.events.items[0]?.kind).toBe("interaction");

        const missing = yield* call(handler, "/api/sessions/missing");
        expect(missing.status).toBe(404);

        const errors = yield* call(handler, "/api/errors");
        const groups = decodeJson(ErrorGroups, errors.text);
        expect(groups).toHaveLength(1);
        expect(groups[0]?.code).toBe("render/failed");
        expect(groups[0]?.count).toBe(1);

        const latency = yield* call(handler, "/api/latency");
        const summary = decodeJson(Latency, latency.text);
        expect(summary.count).toBe(3);
        expect(summary.p50).toBe(24);
        expect(summary.p95).toBe(48);
      }),
    ),
  );

  it.effect("serves overview and evaluated alerts", () =>
    withApp(
      (handler) =>
        Effect.gen(function* () {
          const alerts = yield* call(handler, "/api/alerts");
          const fired = decodeJson(Alerts, alerts.text);
          expect(fired).toHaveLength(1);
          expect(fired[0]?.ruleId).toBe("errors");
          expect(fired[0]?.kind).toBe("error-rate");

          const overview = yield* call(handler, "/api/overview");
          const parsed = decodeJson(
            Schema.Struct({
              generatedAt: Schema.Finite,
              window: Schema.Struct({ since: Schema.Finite, until: Schema.Finite }),
              stats: Schema.Struct({ total: Schema.Finite, errors: Schema.Finite }),
              sessions: SessionPage,
              errors: ErrorGroups,
              latency: Latency,
              alerts: Alerts,
            }),
            overview.text,
          );
          expect(parsed.stats.total).toBe(4);
          expect(parsed.stats.errors).toBe(1);
          expect(parsed.sessions.total).toBe(2);
          expect(parsed.alerts).toHaveLength(1);
        }),
      {
        alerts: [
          {
            kind: "error-rate",
            id: "errors",
            threshold: 0.1,
            minSamples: 2,
            windowMs: 60_000,
          },
        ],
      },
    ),
  );

  it.effect("returns 404 for an unknown session and event", () =>
    withApp((handler) =>
      Effect.gen(function* () {
        const session = yield* call(handler, "/api/sessions/missing");
        expect(session.status).toBe(404);
        const event = yield* call(handler, "/api/events/missing");
        expect(event.status).toBe(404);
      }),
    ),
  );
});
