import { assert, it, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import {
  CloudApi,
  CloudStore,
  ControlPlane,
  DeploymentManifest,
  EnvironmentId,
  MemoryStore,
  ProjectId,
  Slug,
  UsagePeriod,
  apiHandlers,
  bearerAuthLayer,
  bearerClientLayer,
  fakeApiKeyVerifierLayer,
  makeControlPlane,
  openApi,
} from "../index";

const tokenA = "test-token-a";
const tokenB = "test-token-b";
const tokenFree = "test-token-free";

const fixture = Effect.runSync(
  Effect.gen(function* () {
    const store = yield* MemoryStore.make();
    const plane = yield* makeControlPlane().pipe(
      Effect.provideService(CloudStore, store),
    );
    const project = yield* plane.createProject({
      name: "Acme",
      slug: Slug.make("acme"),
      plan: "team",
    });
    const app = yield* plane.createApp({
      projectId: project.id,
      name: "Assistant",
      slug: Slug.make("assistant"),
    });
    const production = yield* plane.createEnvironment({
      appId: app.id,
      name: "production",
    });
    const otherProject = yield* plane.createProject({
      name: "Other",
      slug: Slug.make("other"),
      plan: "team",
    });
    const freeProject = yield* plane.createProject({
      name: "Free",
      slug: Slug.make("free"),
      plan: "free",
    });
    const freeApp = yield* plane.createApp({
      projectId: freeProject.id,
      name: "Free Assistant",
      slug: Slug.make("free-assistant"),
    });
    return {
      store,
      plane,
      project,
      app,
      production,
      otherProject,
      freeProject,
      freeApp,
    };
  }),
);

const PlaneLayer = Layer.succeed(ControlPlane, fixture.plane);
const VerifierLayer = fakeApiKeyVerifierLayer([
  {
    token: tokenA,
    principal: { keyId: "key_a", projectId: fixture.project.id },
  },
  {
    token: tokenB,
    principal: { keyId: "key_b", projectId: fixture.otherProject.id },
  },
  {
    token: tokenFree,
    principal: { keyId: "key_free", projectId: fixture.freeProject.id },
  },
]);
const AuthLayer = bearerAuthLayer.pipe(Layer.provide(VerifierLayer));
const HandlerLayer = apiHandlers.pipe(
  Layer.provide(PlaneLayer),
  Layer.provide(AuthLayer),
);
const TestLayer = Layer.mergeAll(
  PlaneLayer,
  AuthLayer,
  HandlerLayer,
  HttpServer.layerServices,
);

const makeClient = HttpApiTest.groups(CloudApi, ["control"]);

const manifest = (label: string): DeploymentManifest => ({
  runtime: "worker",
  entrypoint: "dist/index.js",
  build: `build-${label}`,
  platform: "discord",
  variables: {},
  secrets: [],
});

layer(TestLayer)("control plane HTTP API", (it) => {
  it.effect("serves a project through the typed client", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const project = yield* client.control.getProject({
        params: { projectId: fixture.project.id },
      });
      assert.strictEqual(project.name, "Acme");
    }).pipe(Effect.provide(bearerClientLayer(tokenA))),
  );

  it.effect("rejects a project id outside the key scope", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.control
        .getProject({
          params: {
            projectId: ProjectId.make(
              "prj_00000000-0000-0000-0000-000000000000",
            ),
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "Unauthorized");
    }).pipe(Effect.provide(bearerClientLayer(tokenA))),
  );

  it.effect("maps a missing environment to a typed 404 on deploy", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.control
        .deploy({
          params: {
            environmentId: EnvironmentId.make("env_00000000-0000-0000-0000-000000000000"),
          },
          payload: { version: "1.0.0", manifest: manifest("missing") },
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "CloudNotFound");
    }).pipe(Effect.provide(bearerClientLayer(tokenA))),
  );

  it.effect("maps a plan limit to a typed 402", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.control
        .createApp({
          params: { projectId: fixture.freeProject.id },
          payload: {
            name: "Second Free App",
            slug: Slug.make("second-free-app"),
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "PlanLimitExceeded");
    }).pipe(Effect.provide(bearerClientLayer(tokenFree))),
  );

  it.effect("rejects an unknown bearer token", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.control
        .getProject({ params: { projectId: fixture.project.id } })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "Unauthorized");
    }).pipe(Effect.provide(bearerClientLayer("wrong-token"))),
  );

  it.effect("rejects a cross-tenant project read", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const error = yield* client.control
        .getProject({ params: { projectId: fixture.project.id } })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "Unauthorized");
    }).pipe(Effect.provide(bearerClientLayer(tokenB))),
  );

  it.effect("redacts secret locators in every response", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const locator = "vault://teams/acme/discord-bot-token";
      yield* client.control.addSecret({
        params: { projectId: fixture.project.id },
        payload: {
          name: "discord-bot-token",
          provider: "vault",
          locator,
        },
      });
      const secrets = yield* client.control.listSecrets({
        params: { projectId: fixture.project.id },
      });
      const secret = secrets[0];
      assert.isDefined(secret);
      assert.notInclude(JSON.stringify(secret), locator);
      assert.strictEqual(secret?.locatorHint.endsWith("oken"), true);
    }).pipe(Effect.provide(bearerClientLayer(tokenA))),
  );

  it.effect("round-trips deploy, usage and invoice preview", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const period = UsagePeriod.make("2026-12");
      yield* client.control.deploy({
        params: { environmentId: fixture.production.id },
        payload: { version: "1.0.0", manifest: manifest("http") },
      });
      yield* client.control.recordUsage({
        params: { appId: fixture.app.id },
        payload: {
          metric: "monthlyActiveSessions",
          quantity: 6_000,
          period,
        },
      });
      const totals = yield* client.control.getUsage({
        params: { appId: fixture.app.id },
        query: { period },
      });
      assert.strictEqual(totals.monthlyActiveSessions, 6_000);

      const records = yield* client.control.getUsageRecords({
        params: { appId: fixture.app.id },
        query: { period },
      });
      assert.strictEqual(records.length, 1);
      assert.strictEqual(records[0]?.quantity, 6_000);

      const invoice = yield* client.control.getInvoice({
        params: { appId: fixture.app.id },
        query: { period },
      });
      assert.strictEqual(invoice.totalCents, 5_100);

      const deployments = yield* client.control.listDeployments({
        params: { environmentId: fixture.production.id },
        query: {},
      });
      assert.strictEqual(deployments.length, 1);
    }).pipe(Effect.provide(bearerClientLayer(tokenA))),
  );
});

it("exports an OpenAPI document for the typed routes", () => {
  const document = openApi();
  assert.isTrue(Object.keys(document.paths).includes("/v1/projects/{projectId}"));
  assert.isTrue(
    Object.keys(document.paths).includes(
      "/v1/environments/{environmentId}/deployments",
    ),
  );
});
