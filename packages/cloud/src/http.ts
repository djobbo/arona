import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { CloudApi } from "./api";
import { CurrentPrincipal, layer as bearerAuthLayer } from "./auth";
import { ControlPlane } from "./control-plane";
import { type AppId, type EnvironmentId, type ProjectId, currentUsagePeriod } from "./domain";
import { unauthorized, type Unauthorized } from "./errors";

const guardProject = (projectId: ProjectId): Effect.Effect<void, Unauthorized, CurrentPrincipal> =>
  Effect.gen(function* () {
    const principal = yield* CurrentPrincipal;
    if (principal.projectId !== projectId) {
      return yield* unauthorized("API key is not scoped to this project");
    }
  });

/**
 * Handlers for the authenticated control group.
 *
 * Every project-scoped route resolves the owning project and compares it with
 * the principal before touching data. A key for one tenant cannot read or write
 * another tenant's app, environment, usage, or secrets.
 */
export const ControlApiHandlers = HttpApiBuilder.group(
  CloudApi,
  "control",
  Effect.fn(function* (handlers) {
    const plane = yield* ControlPlane;

    const guardApp = (appId: AppId) =>
      Effect.gen(function* () {
        const app = yield* plane.getApp(appId);
        yield* guardProject(app.projectId);
        return app;
      });

    const guardEnvironment = (environmentId: EnvironmentId) =>
      Effect.gen(function* () {
        const environment = yield* plane.getEnvironment(environmentId);
        yield* guardApp(environment.appId);
        return environment;
      });

    return handlers.handleAll({
      getProject: ({ params }) =>
        Effect.gen(function* () {
          yield* guardProject(params.projectId);
          return yield* plane.getProject(params.projectId);
        }),
      createApp: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardProject(params.projectId);
          return yield* plane.createApp({
            projectId: params.projectId,
            name: payload.name,
            slug: payload.slug,
          });
        }),
      listApps: ({ params }) =>
        Effect.gen(function* () {
          yield* guardProject(params.projectId);
          return yield* plane.listApps(params.projectId);
        }),
      createEnvironment: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.createEnvironment({
            appId: params.appId,
            name: payload.name,
          });
        }),
      listEnvironments: ({ params }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.listEnvironments(params.appId);
        }),
      deploy: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardEnvironment(params.environmentId);
          return yield* plane.deploy({
            environmentId: params.environmentId,
            version: payload.version,
            manifest: payload.manifest,
          });
        }),
      rollback: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardEnvironment(params.environmentId);
          return yield* plane.rollback({
            environmentId: params.environmentId,
            deploymentId: payload.deploymentId,
          });
        }),
      listDeployments: ({ params, query }) =>
        Effect.gen(function* () {
          yield* guardEnvironment(params.environmentId);
          return yield* plane.listDeployments({
            environmentId: params.environmentId,
            limit: query.limit,
          });
        }),
      recordUsage: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.recordUsage({
            appId: params.appId,
            metric: payload.metric,
            quantity: payload.quantity,
            // The server owns the period: a caller cannot backdate usage into
            // another month to bypass a cap or rewrite a closed invoice.
            period: currentUsagePeriod(),
            environmentId: payload.environmentId,
          });
        }),
      getUsage: ({ params, query }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.usageTotals({
            appId: params.appId,
            period: query.period,
            environmentId: query.environmentId,
          });
        }),
      getUsageRecords: ({ params, query }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.usageRecords({
            appId: params.appId,
            period: query.period,
            environmentId: query.environmentId,
            limit: query.limit,
          });
        }),
      getInvoice: ({ params, query }) =>
        Effect.gen(function* () {
          yield* guardApp(params.appId);
          return yield* plane.invoicePreview({
            appId: params.appId,
            period: query.period,
          });
        }),
      addSecret: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardProject(params.projectId);
          return yield* plane.addSecretRef({
            projectId: params.projectId,
            name: payload.name,
            provider: payload.provider,
            locator: payload.locator,
            environmentId: payload.environmentId,
          });
        }),
      listSecrets: ({ params }) =>
        Effect.gen(function* () {
          yield* guardProject(params.projectId);
          return yield* plane.listSecretRefs(params.projectId);
        }),
      addDomain: ({ params, payload }) =>
        Effect.gen(function* () {
          yield* guardEnvironment(params.environmentId);
          return yield* plane.addDomain({
            environmentId: params.environmentId,
            hostname: payload.hostname,
          });
        }),
      listDomains: ({ params }) =>
        Effect.gen(function* () {
          yield* guardEnvironment(params.environmentId);
          return yield* plane.listDomains(params.environmentId);
        }),
    });
  }),
);

export const SystemApiHandlers = HttpApiBuilder.group(
  CloudApi,
  "system",
  Effect.fn(function* (handlers) {
    yield* Effect.void;
    return handlers.handleAll({
      health: () => Effect.succeed({ status: "ok" as const }),
    });
  }),
);

/** All handler groups, still requiring `ControlPlane` and `BearerAuth`. */
export const handlers = Layer.mergeAll(ControlApiHandlers, SystemApiHandlers);

/**
 * The complete HTTP route layer, including bearer middleware and the
 * `/openapi.json` document.
 *
 * Provide `ControlPlane` (usually `ControlPlane.layer` over a store) and an
 * `ApiKeyVerifier` (for example `ApiKeyVerifier.layerFake` or a host-specific
 * key table). Serve the result with `HttpRouter.serve` or
 * `HttpRouter.toWebHandler`.
 */
export const routes = HttpApiBuilder.layer(CloudApi, {
  openapiPath: "/openapi.json",
}).pipe(Layer.provide(handlers), Layer.provide(bearerAuthLayer));
