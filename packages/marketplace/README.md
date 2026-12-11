# @arona/marketplace

The registry core for Arona components, plugins, templates, and agencies.

It owns the parts every marketplace needs before it owns any infrastructure:

- a manifest schema, decoded with Effect `Schema`
- semver parsing, ranges, and version resolution (no Node `semver` dependency)
- host compatibility checks and a dry-run install plan
- search and filtering over a store interface
- a memory store and a SQL adapter written against `effect/sql`
- integer revenue-share and payout metadata (no payment provider calls)
- CLI-friendly JSON documents and an HTTP handler for a registry API

## Why

Arona packages run inside a bot that a user already trusts. Publishing needs a
stable contract for entry points, permissions, and host compatibility; installing
needs a deterministic, inspectable plan before code is mounted; and paid packages
need accounting that is reproducible without calling Stripe from a library.

`@arona/marketplace` is transport and vendor neutral. It depends only on
`effect`, so the same registry logic runs in Node, a Cloudflare Worker, or a
browser tab. Storage and HTTP are interfaces: provide the memory store for tests
and tooling, the SQL adapter for a service, or implement `MarketplaceStore`
yourself.

## Runnable example

```ts
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { Marketplace, marketplaceLayer, marketplaceMemoryStoreLayer } from "@arona/marketplace";

const program = Effect.gen(function* () {
  const marketplace = yield* Marketplace;

  yield* marketplace.publish({
    manifest: {
      name: "@acme/weather",
      kind: "plugin",
      version: "1.0.0",
      description: "Weather lookups for Arona commands",
      compatibility: { arona: ">=0.1.0 <1.0.0" },
      entry: "./dist/index.js",
      permissions: ["interactions", "network"],
      pricing: { model: "free", currency: "USD", amountMinor: 0, revenueShareBps: 8000 },
      publisher: { id: "acme", name: "Acme" },
      integrity: "sha256-4f0c2f0f6a4d0b9c8e7f6a5b4c3d2e1f00112233445566778899aabbccddeeff",
    },
  });

  return yield* marketplace.plan({
    name: "@acme/weather",
    host: { arona: "0.1.4" },
  });
});

const services = marketplaceLayer().pipe(
  Layer.provide(Layer.merge(marketplaceMemoryStoreLayer, Digest.layerWebCrypto)),
);

Effect.runPromise(Effect.provide(program, services)).then((plan) => console.log(plan.steps));
```

## Manifest

```json
{
  "name": "@acme/weather",
  "kind": "plugin",
  "version": "1.4.0",
  "description": "Weather lookups for Arona commands",
  "compatibility": {
    "arona": ">=0.1.0 <1.0.0",
    "peers": { "@arona/logging": "^2.0.0" }
  },
  "entry": "./dist/index.js",
  "permissions": ["interactions", "network", "storage"],
  "pricing": {
    "model": "subscription",
    "currency": "USD",
    "amountMinor": 500,
    "interval": "month",
    "revenueShareBps": 8000
  },
  "publisher": { "id": "acme", "name": "Acme", "verified": true },
  "integrity": "sha256-<64 lowercase hex characters>",
  "keywords": ["weather", "api"],
  "dependencies": { "@arona/cache": "^1.2.0" }
}
```

Validation is two-layered. `Schema` checks field shapes, brands, patterns, and
lengths; `manifestIssues` checks the rules that span fields:

- free packages cost `0` and have no interval; subscriptions need an interval
  and a positive price; one-time and usage pricing have no interval
- permissions and keywords are unique
- `entry` stays inside the package and has no traversal, absolute path, or URL
- dependencies cannot name the package itself
- compatibility peers and dependencies use package names

`decodeManifest` fails with every issue it can report as an `InvalidManifest`.
`inspectManifest` returns the same result as data, which is what a CLI should
print before sending a publish request.

## Versions and compatibility

`parseVersion`, `compare`, `parseRange`, and `satisfies` implement semver 2.0.0
precedence and the range forms publishers actually use: exact and partial
versions, `^`, `~`, comparators, wildcards, hyphen ranges, and `||` unions.
Prereleases only satisfy a range when a bound names the same
`major.minor.patch` tuple, unless `includePrerelease` is set.

`checkCompatibility(manifest, host)` reports one reason per failure: the Arona
range, a missing peer, or a peer outside its range. It never throws; a plan
decides whether to reject.

`Marketplace.resolve(name, range)` selects the highest satisfying release.
`Marketplace.plan({ name, range, host })` resolves the root, then its
dependencies, orders them dependencies-first, checks every package against the
host, aggregates permissions and charges, and returns `dryRun: true` with
warnings for cycles or conflicting ranges. It rejects an incompatible package by
default; pass `strictCompatibility: false` to inspect the reasons instead.

## Publishing flow

1. **Author** writes the manifest and builds the package. The artifact digest is
   the SHA-256 of the exact bytes served to installers, written as
   `sha256-<hex>`.
2. **Validate** locally with `decodeManifest` / `inspectManifest` and resolve the
   install plan against representative host versions.
3. **Publish** to `POST /packages` or `Marketplace.publish`:

   ```json
   {
     "manifest": { "...": "..." },
     "artifactBase64": "<base64 of the artifact bytes>"
   }
   ```

   The registry decodes the manifest, rejects an existing `name@version`
   (versions are immutable), verifies the artifact digest when bytes are
   present, and stores the release. Set `requireArtifact: true` on the layer to
   refuse metadata-only publishes.

4. **Index** the release. The store adapter writes indexed `name`, `version`,
   `kind`, and `publisher` columns and the manifest JSON.

## Review flow

Automated review, in order:

| Check                                     | Result                                            |
| ----------------------------------------- | ------------------------------------------------- |
| Manifest schema and cross-field rules     | `InvalidManifest` with paths                      |
| Semver and compatibility ranges           | `InvalidManifest`                                 |
| Artifact digest                           | `IntegrityMismatch` with expected and actual      |
| Version already published                 | `VersionExists` (immutable)                       |
| Host compatibility for the declared range | `IncompatibleHost` with reasons                   |
| Dependency existence and ranges           | `MissingDependency`, `DependencyRangeUnsatisfied` |
| Pricing cross-field rules                 | `InvalidManifest`                                 |

Human review focuses on what a schema cannot decide: whether requested
permissions match observed behaviour, whether the publisher identity is verified,
whether usage pricing is metered honestly, and whether the entry point only
imports declared peers.

Rejected publishes leave no row. Accepted versions are immutable; a fix is a new
version. Deletion is an operator action (`MarketplaceStore.remove`), not an
author action.

## Search

`Marketplace.search` groups releases by package and returns the newest matching
release per package. Filters: `text` (name, description, keywords, publisher),
`kind`, `publisher` (id or name), `permissions` (all required), `maxPriceMinor`,
and `compatibleWith` (a host). `limit` defaults to `20` and is capped at `100`;
`offset` pages the stable name ordering.

## Revenue

Amounts are integer minor units. `calculateRevenue` returns gross, processing
fee, net, publisher share, platform share, and payout metadata:

```
gross          = amountMinor * units
processingFee  = ceil(gross * processingFeeBps / 10000)
net            = gross - processingFee
publisherShare = floor(net * revenueShareBps / 10000)
platformShare  = net - publisherShare
```

Processing rounds up and the publisher share rounds down, so the platform takes
the remainder and `publisherShare + platformShare === net` always holds. The
payout record names the beneficiary, amount, currency, `manual-invoice` method,
and monthly cycle. No payment provider is called.

## Stores

`marketplaceMemoryStoreLayer` is an in-process `Ref<HashMap>` store.

`makeSqlStore(client)` and `sqlMarketplaceStoreLayer(client)` accept any
`effect/sql` `SqlClient`. The DDL and queries use the portable subset shared by
SQLite/D1 and Postgres: `TEXT` columns, a composite primary key, tagged-template
parameters (each driver renders its own placeholders), `ON CONFLICT` upserts, and
`IF NOT EXISTS`. Migrations are idempotent; pass `{ migrate: false }` when your
deployment runs them separately.

`MarketplaceStore` is a `Context.Service` with `put`, `get`, `versions`, `all`,
and `remove`. `all` is a lazy `Effect` value, not a function, so the service shape
stays Effect-native.

## HTTP API

`handle(request)` takes a normalized request and never fails; `httpHandler` is
the `effect/http` adapter. Names in paths are URL-encoded (`%40acme%2Fweather`).

| Method | Path                               | Purpose                                                                                 |
| ------ | ---------------------------------- | --------------------------------------------------------------------------------------- |
| `GET`  | `/`                                | service name, API version, route list                                                   |
| `GET`  | `/packages`                        | search (`q`, `kind`, `publisher`, `permission`, `maxPrice`, `arona`, `limit`, `offset`) |
| `GET`  | `/packages/:name`                  | versions, newest first                                                                  |
| `GET`  | `/packages/:name/:version`         | manifest                                                                                |
| `GET`  | `/packages/:name/:version/install` | dry-run plan (`arona` required, `range`, `strict`)                                      |
| `GET`  | `/packages/:name/:version/revenue` | payout metadata (`units`, `processingFeeBps`)                                           |
| `POST` | `/packages`                        | publish `{ manifest, artifactBase64? }`                                                 |

Responses are `{ "ok": true, "data": ... }` or
`{ "ok": false, "error": { "code", "message", "details?" } }`. Status codes:
`400` malformed request or range, `404` missing package/version/route, `409`
immutable version, digest mismatch, dependency conflict, or incompatible host,
`422` invalid manifest or missing dependency, `500` store failure.

Every document has a matching renderer in `json.ts` (`publishedJson`,
`manifestJson`, `versionsJson`, `searchJson`, `planJson`, `payoutJson`,
`validationJson`, `errorJson`), each ending in a newline for CLI output.

## Tests

```sh
vpr --filter @arona/marketplace check:types
vpr --filter @arona/marketplace check:lint
vpr --filter @arona/marketplace test
vpr --filter @arona/marketplace build
```

The suite covers manifest validation, semver and range resolution (including
property tests), compatibility rejection, install plans and cycles, search,
memory and SQLite stores, integrity tamper detection, revenue conservation,
JSON output, and every HTTP route.

## Constraints

- No artifact hosting. The registry verifies digests; storing bundles, signing,
  and serving them is deployment work.
- No payment calls. Revenue is metadata; a payout run consumes it.
- SQL portability means the Postgres/SQLite family. A driver with a different
  upsert syntax needs a small adapter, not a rewrite.
- Search scans the release table. It is sized for a registry, not a search
  engine; add a derived index when the catalogue outgrows one process.
- A dependency reached twice with conflicting ranges keeps the first resolution
  and records a warning; it does not fail the plan. Tighten the manifest or pin
  a version if a conflict must be fatal.
