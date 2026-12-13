import { Clock, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { dashboardCss, dashboardHtml, dashboardJs } from "./dashboard";
import { evaluateRules, type AlertRule } from "./alerts";
import { EventKind } from "./schema";
import {
  InspectorStore,
  type ErrorQuery,
  type EventQuery,
  type InspectorStoreError,
  type LatencyQuery,
  type SessionQuery,
} from "./store";

/** Options for the inspector HTTP routes. */
export interface HttpRoutesOptions {
  /** Dashboard heading. Defaults to `Arona Inspector`. */
  readonly title?: string | undefined;
  /** Rules evaluated by `GET /api/alerts` and the overview payload. */
  readonly alerts?: ReadonlyArray<AlertRule> | undefined;
}

const contentSecurityPolicy = [
  "default-src 'none'",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const commonHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
} as const;

const json = (body: unknown, status = 200): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.setHeaders(HttpServerResponse.jsonUnsafe(body, { status }), commonHeaders);

const page = (body: string, contentType: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.setHeaders(HttpServerResponse.text(body, { contentType }), {
    ...commonHeaders,
    "content-security-policy": contentSecurityPolicy,
  });

const badRequest = (message: string): HttpServerResponse.HttpServerResponse =>
  json({ error: message }, 400);

const notFound = (message: string): HttpServerResponse.HttpServerResponse =>
  json({ error: message }, 404);

const storeUnavailable = (): HttpServerResponse.HttpServerResponse =>
  json({ error: "Inspector store unavailable" }, 503);

const storeOption = <A, R>(
  effect: Effect.Effect<A, InspectorStoreError, R>,
): Effect.Effect<Option.Option<A>, never, R> =>
  effect.pipe(
    Effect.tapError((error) => Effect.logWarning("Inspector store query failed", error)),
    Effect.asSome,
    Effect.orElseSucceed(() => Option.none<A>()),
  );

const parseParams = <
  A,
  I extends Readonly<Record<string, string | ReadonlyArray<string> | undefined>>,
>(
  schema: Schema.ConstraintCodec<A, I, never, unknown>,
): Effect.Effect<
  Option.Option<A>,
  never,
  HttpRouter.RouteContext | HttpServerRequest.ParsedSearchParams
> =>
  HttpRouter.schemaParams(schema).pipe(
    Effect.asSome,
    Effect.orElseSucceed(() => Option.none<A>()),
  );

const EventQueryParams = Schema.Struct({
  session: Schema.optional(Schema.String),
  component: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(EventKind),
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
  order: Schema.optional(Schema.Literals(["newest", "oldest"])),
  offset: Schema.optional(Schema.FiniteFromString),
  limit: Schema.optional(Schema.FiniteFromString),
});

const SessionQueryParams = Schema.Struct({
  platform: Schema.optional(Schema.String),
  component: Schema.optional(Schema.String),
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
  order: Schema.optional(Schema.Literals(["newest", "oldest"])),
  offset: Schema.optional(Schema.FiniteFromString),
  limit: Schema.optional(Schema.FiniteFromString),
});

const SessionDetailQueryParams = Schema.Struct({
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
  order: Schema.optional(Schema.Literals(["newest", "oldest"])),
  limit: Schema.optional(Schema.FiniteFromString),
});

const ErrorQueryParams = Schema.Struct({
  code: Schema.optional(Schema.String),
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
  limit: Schema.optional(Schema.FiniteFromString),
});

const LatencyQueryParams = Schema.Struct({
  component: Schema.optional(Schema.String),
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
});

const OverviewQueryParams = Schema.Struct({
  since: Schema.optional(Schema.FiniteFromString),
  until: Schema.optional(Schema.FiniteFromString),
});

const OverviewWindow = 60 * 60 * 1_000;
const OVERVIEW_PAGE_LIMIT = 10;

const windowOf = (
  query: { readonly since?: number | undefined; readonly until?: number | undefined },
  now: number,
): { readonly since: number; readonly until: number } => ({
  since: query.since ?? now - OverviewWindow,
  until: query.until ?? now,
});

/**
 * The inspector's minimal JSON API plus the HTML dashboard.
 *
 * Routes are read-only. Event data enters through {@link InspectorStore}, so a
 * host can decide where and how events are recorded without exposing a write
 * endpoint. The dashboard is plain HTML, CSS, and JavaScript; it uses the same
 * JSON routes as any other client.
 */
export const routes = (options: HttpRoutesOptions = {}) => {
  const title = options.title ?? "Arona Inspector";
  const alertRules = options.alerts ?? [];

  const health = HttpRouter.route(
    "GET",
    "/api/health",
    Effect.gen(function* () {
      const store = yield* InspectorStore;
      const stats = yield* storeOption(store.stats());
      if (Option.isNone(stats)) return storeUnavailable();
      return json({
        ok: true,
        service: "@arona/inspector",
        events: stats.value.total,
        sessions: stats.value.sessions,
        capacity: stats.value.capacity,
      });
    }),
  );

  const events = HttpRouter.route(
    "GET",
    "/api/events",
    Effect.gen(function* () {
      const parsed = yield* parseParams(EventQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid event query");
      const params = parsed.value;
      const store = yield* InspectorStore;
      const query: EventQuery = {
        ...(params.session === undefined ? {} : { sessionId: params.session }),
        ...(params.component === undefined ? {} : { component: params.component }),
        ...(params.platform === undefined ? {} : { platform: params.platform }),
        ...(params.error === undefined ? {} : { errorCode: params.error }),
        ...(params.kind === undefined ? {} : { kind: params.kind }),
        ...(params.since === undefined ? {} : { since: params.since }),
        ...(params.until === undefined ? {} : { until: params.until }),
        ...(params.order === undefined ? {} : { order: params.order }),
        ...(params.offset === undefined ? {} : { offset: params.offset }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
      };
      const result = yield* storeOption(store.query(query));
      if (Option.isNone(result)) return storeUnavailable();
      return json(result.value);
    }),
  );

  const event = HttpRouter.route(
    "GET",
    "/api/events/:id",
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const id = params["id"];
      if (id === undefined) return badRequest("Missing event id");
      const store = yield* InspectorStore;
      const result = yield* storeOption(store.get(id));
      if (Option.isNone(result)) return storeUnavailable();
      if (Option.isNone(result.value)) return notFound(`Unknown event ${id}`);
      return json(result.value.value);
    }),
  );

  const sessions = HttpRouter.route(
    "GET",
    "/api/sessions",
    Effect.gen(function* () {
      const parsed = yield* parseParams(SessionQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid session query");
      const params = parsed.value;
      const store = yield* InspectorStore;
      const query: SessionQuery = {
        ...(params.platform === undefined ? {} : { platform: params.platform }),
        ...(params.component === undefined ? {} : { component: params.component }),
        ...(params.since === undefined ? {} : { since: params.since }),
        ...(params.until === undefined ? {} : { until: params.until }),
        ...(params.order === undefined ? {} : { order: params.order }),
        ...(params.offset === undefined ? {} : { offset: params.offset }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
      };
      const result = yield* storeOption(store.sessions(query));
      if (Option.isNone(result)) return storeUnavailable();
      return json(result.value);
    }),
  );

  const session = HttpRouter.route(
    "GET",
    "/api/sessions/:id",
    Effect.gen(function* () {
      const routeParams = yield* HttpRouter.params;
      const sessionId = routeParams["id"];
      if (sessionId === undefined) return badRequest("Missing session id");
      const parsed = yield* parseParams(SessionDetailQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid session query");
      const params = parsed.value;
      const store = yield* InspectorStore;
      const result = yield* storeOption(
        store.query({
          sessionId,
          ...(params.since === undefined ? {} : { since: params.since }),
          ...(params.until === undefined ? {} : { until: params.until }),
          ...(params.order === undefined ? {} : { order: params.order }),
          ...(params.limit === undefined ? {} : { limit: params.limit }),
        }),
      );
      if (Option.isNone(result)) return storeUnavailable();
      if (result.value.total === 0) return notFound(`Unknown session ${sessionId}`);
      return json({ sessionId, events: result.value });
    }),
  );

  const errors = HttpRouter.route(
    "GET",
    "/api/errors",
    Effect.gen(function* () {
      const parsed = yield* parseParams(ErrorQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid error query");
      const params = parsed.value;
      const store = yield* InspectorStore;
      const query: ErrorQuery = {
        ...(params.code === undefined ? {} : { code: params.code }),
        ...(params.since === undefined ? {} : { since: params.since }),
        ...(params.until === undefined ? {} : { until: params.until }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
      };
      const result = yield* storeOption(store.errorGroups(query));
      if (Option.isNone(result)) return storeUnavailable();
      return json(result.value);
    }),
  );

  const latency = HttpRouter.route(
    "GET",
    "/api/latency",
    Effect.gen(function* () {
      const parsed = yield* parseParams(LatencyQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid latency query");
      const params = parsed.value;
      const store = yield* InspectorStore;
      const query: LatencyQuery = {
        ...(params.component === undefined ? {} : { component: params.component }),
        ...(params.since === undefined ? {} : { since: params.since }),
        ...(params.until === undefined ? {} : { until: params.until }),
      };
      const result = yield* storeOption(store.latency(query));
      if (Option.isNone(result)) return storeUnavailable();
      return json(result.value);
    }),
  );

  const alerts = HttpRouter.route(
    "GET",
    "/api/alerts",
    Effect.gen(function* () {
      const result = yield* storeOption(evaluateRules(alertRules));
      if (Option.isNone(result)) return storeUnavailable();
      return json(result.value);
    }),
  );

  const overview = HttpRouter.route(
    "GET",
    "/api/overview",
    Effect.gen(function* () {
      const parsed = yield* parseParams(OverviewQueryParams);
      if (Option.isNone(parsed)) return badRequest("Invalid overview query");
      const now = yield* Clock.currentTimeMillis;
      const window = windowOf(parsed.value, now);
      const store = yield* InspectorStore;

      const stats = yield* storeOption(store.stats(window));
      const sessions = yield* storeOption(
        store.sessions({
          since: window.since,
          until: window.until,
          limit: OVERVIEW_PAGE_LIMIT,
        }),
      );
      const errors = yield* storeOption(
        store.errorGroups({
          since: window.since,
          until: window.until,
          limit: OVERVIEW_PAGE_LIMIT,
        }),
      );
      const latency = yield* storeOption(store.latency(window));
      const alerts = yield* storeOption(evaluateRules(alertRules, { now }));

      const collected = Option.all({ stats, sessions, errors, latency, alerts });
      if (Option.isNone(collected)) return storeUnavailable();

      return json({
        generatedAt: now,
        window,
        stats: collected.value.stats,
        sessions: collected.value.sessions,
        errors: collected.value.errors,
        latency: collected.value.latency,
        alerts: collected.value.alerts,
      });
    }),
  );

  const dashboard = HttpRouter.route(
    "GET",
    "/",
    HttpServerResponse.text(dashboardHtml(title), { contentType: "text/html; charset=utf-8" }).pipe(
      HttpServerResponse.setHeaders({
        ...commonHeaders,
        "content-security-policy": contentSecurityPolicy,
      }),
    ),
  );

  const dashboardAlias = HttpRouter.route(
    "GET",
    "/dashboard",
    HttpServerResponse.text(dashboardHtml(title), { contentType: "text/html; charset=utf-8" }).pipe(
      HttpServerResponse.setHeaders({
        ...commonHeaders,
        "content-security-policy": contentSecurityPolicy,
      }),
    ),
  );

  const css = HttpRouter.route(
    "GET",
    "/assets/inspector.css",
    page(dashboardCss, "text/css; charset=utf-8"),
  );

  const js = HttpRouter.route(
    "GET",
    "/assets/inspector.js",
    page(dashboardJs, "text/javascript; charset=utf-8"),
  );

  return HttpRouter.addAll([
    health,
    events,
    event,
    sessions,
    session,
    errors,
    latency,
    alerts,
    overview,
    dashboard,
    dashboardAlias,
    css,
    js,
  ]);
};
