# @arona/cloud

Repo-side scaffolding for Arona Cloud: the control plane a hosted Arona
deployment needs, without any hosted infrastructure, credentials, or payment
provider baked in.

The package is schema-first. Projects, apps, environments, deployments,
domains, secret references, usage records, plans, and invoice previews are all
defined with `effect/Schema`. The same definitions back the in-memory store, an
Effect SQL store, the typed HTTP API, and the OpenAPI export.

## Why

A self-hosted Arona bot needs `@arona/core`, a store, and a platform package.
It does not need tenancy, plans, or invoices. A hosted product does, but those
concerns should not leak into the bot runtime or into a provider SDK.

`@arona/cloud` is the boundary:

| Concern                              | Self-host                                         | Arona Cloud                                       |
| ------------------------------------ | ------------------------------------------------- | ------------------------------------------------- |
| Bot process, interactions, rendering | `@arona/core` + platform                          | same packages                                     |
| Session store                        | `@arona/store-sqlite` / `@arona/store-cloudflare` | same packages, managed per tenant                 |
| Deploy                               | `@arona/deploy-cloudflare` in your account        | control plane records deployments per environment |
| Projects, apps, environments         | one app in one account                            | schema-backed records and quotas                  |
| Domains and secrets                  | your DNS and secret manager                       | references only; values stay in the provider      |
| Usage and billing                    | none                                              | metered usage, plan limits, invoice previews      |

Nothing in this package provisions infrastructure. It records intent and
policy; a host binds the effects to its own deploy runner, DNS, secret manager,
and payment provider.

## Install

```sh
pnpm add @arona/cloud effect
```

`effect` is the only runtime dependency. The SQL store uses `effect/sql`, so add
the driver your host already uses (`@effect/sql-sqlite-node`,
`@effect/sql-d1`, a Postgres client, and so on). The package itself imports no
driver.

## Runnable example

```ts
import { Effect, Layer } from "effect";
import { ControlPlane, MemoryStore, Slug, controlPlaneLayer } from "@arona/cloud";

const program = Effect.gen(function* () {
  const plane = yield* ControlPlane;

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

  const deployed = yield* plane.deploy({
    environmentId: production.id,
    version: "1.0.0",
    manifest: {
      runtime: "worker",
      entrypoint: "dist/index.js",
      build: "build-2026-12-11",
      platform: "discord",
      variables: { ARONA_ENV: "production" },
      secrets: ["discord-bot-token"], // names, never values
    },
  });

  yield* plane.recordUsage({
    appId: app.id,
    metric: "interactions",
    quantity: 1_200,
  });

  const invoice = yield* plane.invoicePreview({ appId: app.id });
  yield* Effect.log(deployed.id, invoice.totalCents);
});

await Effect.runPromise(
  program.pipe(Effect.provide(controlPlaneLayer.pipe(Layer.provide(MemoryStore.layer)))),
);
```

`MemoryStore` is process-local. For a real deployment, provide a `CloudStore`
backed by `effect/sql`:

```ts
import { SqliteClient } from "@effect/sql-sqlite-node";
import { Layer } from "effect";
import { SqlStore, controlPlaneLayer } from "@arona/cloud";

const Database = SqliteClient.layer({ filename: "./arona-cloud.db" });
export const CloudLayer = controlPlaneLayer.pipe(
  Layer.provide(SqlStore.layer().pipe(Layer.provide(Database))),
);
```

## HTTP API

`CloudApi` defines typed routes, typed payloads, and typed errors. Errors are
schema classes with `httpApiStatus`, so the HTTP layer maps them without a
switch:

- `CloudValidation` -> 400
- `Unauthorized` -> 401
- `PlanLimitExceeded` -> 402
- `CloudNotFound` -> 404
- `CloudConflict` -> 409
- `CloudStoreError` -> 500

The control group is `/v1` and requires a bearer token through the pluggable
`ApiKeyVerifier`:

```ts
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import {
  apiRoutes,
  bearerAuthLayer,
  controlPlaneLayer,
  fakeApiKeyVerifierLayer,
  ProjectId,
} from "@arona/cloud";

const projectId = ProjectId.make("prj_00000000-0000-0000-0000-000000000000");

const Verifier = fakeApiKeyVerifierLayer([
  {
    token: "dev-token",
    principal: { keyId: "key_dev", projectId },
  },
]);

const Routes = apiRoutes.pipe(
  Layer.provide(CloudLayer),
  Layer.provide(bearerAuthLayer.pipe(Layer.provide(Verifier))),
);

const Server = HttpRouter.serve(Routes).pipe(Layer.provide(HttpServer.layerServices));
```

Routes:

| Method | Path                                          | Purpose                                                              |
| ------ | --------------------------------------------- | -------------------------------------------------------------------- |
| `GET`  | `/v1/projects/:projectId`                     | read a project                                                       |
| `POST` | `/v1/projects/:projectId/apps`                | create an app                                                        |
| `GET`  | `/v1/projects/:projectId/apps`                | list apps                                                            |
| `POST` | `/v1/apps/:appId/environments`                | create an environment                                                |
| `GET`  | `/v1/apps/:appId/environments`                | list environments                                                    |
| `POST` | `/v1/environments/:environmentId/deployments` | deploy a manifest                                                    |
| `POST` | `/v1/environments/:environmentId/rollback`    | roll back to the current deployment's predecessor, or an explicit id |
| `GET`  | `/v1/environments/:environmentId/deployments` | list deployments (newest first, bounded)                             |
| `POST` | `/v1/apps/:appId/usage`                       | record usage                                                         |
| `GET`  | `/v1/apps/:appId/usage`                       | read app or environment totals                                       |
| `GET`  | `/v1/apps/:appId/usage/records`               | list retained usage records (newest first, bounded)                  |
| `GET`  | `/v1/apps/:appId/invoice`                     | preview an invoice                                                   |
| `POST` | `/v1/projects/:projectId/secrets`             | add a secret reference                                               |
| `GET`  | `/v1/projects/:projectId/secrets`             | list redacted secret references                                      |
| `POST` | `/v1/environments/:environmentId/domains`     | attach a hostname                                                    |
| `GET`  | `/v1/environments/:environmentId/domains`     | list hostnames                                                       |
| `GET`  | `/health`                                     | liveness                                                             |

Every project-scoped handler compares the resolved project with the
`CurrentPrincipal`. A key for one tenant cannot read or write another tenant's
apps, environments, deployments, usage, or secrets.

`openApi()` returns the generated document. `apiRoutes` serves it at
`/openapi.json`.

### Authentication

`ApiKeyVerifier` is a `Context.Service` with one method:

```ts
verify: (credential: Redacted.Redacted<string>) => Effect.Effect<Principal, Unauthorized>;
```

Bind it to a key table, a JWT issuer, or an internal session service. The
package deliberately does not depend on an auth provider. `layerFake` and
`fakeKey` are included for tests and local demos.

## Stores

`CloudStore` is the persistence boundary. It validates ownership and uniqueness,
persists records, and maintains usage aggregates. The control plane owns plan
policy.

- `MemoryStore.layer` keeps everything in `HashMap`/`Chunk` structures behind a
  single `Ref`. It is intended for tests and single-process demos.
- `SqlStore.layer()` accepts any `effect/sql` `SqlClient`. It runs idempotent
  DDL and uses parameterized statements plus `ON CONFLICT` upserts for usage
  totals. SQLite and PostgreSQL are supported by the shipped SQL; there is no
  driver import.

Both stores keep per-environment deployment order and usage aggregates, so
listing deployments and reading totals do not scan the whole store.

## Deployments and rollback

A deployment is immutable. The environment points at its current deployment.

1. Deploy with no current deployment: the new record is `active`.
2. Deploy again: the previous record becomes `superseded`, the new record is
   `active`, and `previousDeploymentId` points at its predecessor.
3. Roll back: the current record becomes `rolledBack`, the target becomes
   `active`, and the environment points at the target.
4. Without an explicit id, rollback follows `previousDeploymentId`.

A deployment can only be rolled back inside its own environment. A cross-app or
cross-environment target is a `CloudConflict`.

Manifests carry `variables` for non-secret configuration and `secrets` for
reference names. Secret values never enter a manifest, deployment, usage
record, or API response.

## Plans, usage, and billing hooks

The catalog is pure data:

- `free`: one app, two environments, hard caps, no overage billing.
- `team`: ten apps, twenty environments, included allowances plus per-1,000
  overage prices.
- `enterprise`: larger allowances and no hard caps.

`ControlPlane` enforces app and environment quotas and checks a usage record
against the plan's hard cap before writing it. `checkPlanLimit` exposes the same
decision without writing.

`usageTotals` aggregates monthly active sessions, interactions, and traces per
app and per environment. Each `recordUsage` call also retains a `UsageRecord`
for audit and recomputation; `usageRecords` lists them with a bounded page.
`invoicePreview` returns a provider-neutral preview:

```ts
{
  appId, period, plan,
  basePriceCents,
  lines: [
    { metric, included, used, overageUnits, overageCents, rateCentsPerThousand }
  ],
  totalCents
}
```

Post the preview to Stripe, Paddle, or an internal ledger in the host. This
package makes no network calls.

## Deployment sketch

A hosted deployment can keep the control plane small and put the long-running
bot elsewhere:

```text
                       bearer token
  dashboard / CLI  ─────────────────▶  cloud API (apiRoutes)
                                             │
                                             ▼
                                     ControlPlane
                                   ┌─────────┴─────────┐
                                   ▼                   ▼
                            SqlStore (Postgres)   plan catalog
                                   │             invoice preview
                                   ▼
                         projects / apps / envs
                         deployments / domains
                         usage aggregates
                                   │
                    ┌──────────────┴──────────────┐
                    ▼                             ▼
             deploy runner                  secret manager
       (@arona/deploy-cloudflare)        (references only)
                    │
                    ▼
             Arona bot workers ────────▶ Discord / Slack
```

The control plane records a deployment; a worker watches for new active
deployments and runs the actual deploy. Domain verification and secret
resolution are host jobs. The repo-side package stays free of provider calls.

## Development

```sh
vpr --filter @arona/cloud check:types
vpr --filter @arona/cloud check:lint
vpr --filter @arona/cloud test
vpr --filter @arona/cloud build
```
