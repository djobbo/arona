/**
 * `@arona/cloud` is the repo-side scaffolding for Arona Cloud.
 *
 * It defines schema-first projects, apps, environments, deployments, domains,
 * secret references, and usage records; a control-plane service over a memory
 * or Effect SQL store; plan limits and invoice previews; and a typed HTTP API.
 *
 * Start with {@link ControlPlane} and {@link CloudStore}. Use `MemoryStore` for
 * tests and `SqlStore` for a real deployment. The package has no payment or auth
 * provider dependency: bind `ApiKeyVerifier` and post `InvoicePreview` to the
 * provider you already use.
 */
export * from "./domain";
export * from "./errors";
export * from "./plan";
export * from "./store";
export * from "./api";

export {
  ApiKeyVerifier,
  BearerAuth,
  CurrentPrincipal,
  clientLayer as bearerClientLayer,
  fakeKey,
  layer as bearerAuthLayer,
  layerFake as fakeApiKeyVerifierLayer,
  type FakeApiKey,
  type Principal,
} from "./auth";

export {
  ControlPlane,
  layer as controlPlaneLayer,
  make as makeControlPlane,
  projectControlPlane,
  type CheckPlanLimitInput,
  type ControlPlaneProjections,
  type Deployments,
  type InvoicePreviewInput,
  type Projects,
  type Secrets,
  type Usage,
  type UsageRecordsInput,
  type UsageTotalsInput,
} from "./control-plane";

/**
 * The HTTP route layer. Provide `ControlPlane` and `ApiKeyVerifier`, then serve
 * it with `HttpRouter.serve` or `HttpRouter.toWebHandler`.
 */
export {
  ControlApiHandlers,
  SystemApiHandlers,
  handlers as apiHandlers,
  routes as apiRoutes,
} from "./http";

export * as MemoryStore from "./store-memory";
export * as SqlStore from "./store-sql";
