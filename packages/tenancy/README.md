# @arona/tenancy

Multi-tenant identity, configuration, flags, components, and secret references
for one bot that serves many Discord guilds or Slack workspaces.

Agencies and SaaS bots run one deployment for many customers. Every
interaction must answer the same questions before any handler runs:

- which tenant is this, and is it installed?
- what config, flags, components, and secret **references** belong to it?
- how do we change that safely, concurrently, and with an audit trail?

`@arona/tenancy` answers those once. Tenant policy is a plain record; storage is
one small adapter; the per-interaction view is a snapshot that cannot name
another tenant.

## Install

```sh
pnpm add @arona/tenancy effect
```

## Runnable example

```ts
import {
  MemoryTenancy,
  TenantScope,
  TenantStore,
  withTenant,
} from "@arona/tenancy";
import { NodeRuntime } from "@effect/platform-node";
import { Effect, Option } from "effect";

const program = Effect.gen(function* () {
  const store = yield* TenantStore;

  const installed = yield* store.install({
    platform: "discord",
    kind: "guild",
    externalId: "1234567890",
    name: "Acme",
    config: { theme: "dark", "checkout.enabled": true },
    flags: {
      "new-checkout": {
        key: "new-checkout",
        enabled: true,
        rollout: { percentage: 25 },
        updatedAt: 0,
      },
    },
    components: { "acme-dashboard": { enabled: true, registeredAt: 0 } },
    // The store keeps a pointer, never the secret value.
    secrets: { stripe: { provider: "env", name: "ACME_STRIPE_KEY" } },
  });

  // One interaction, one tenant. No handler receives a tenant id.
  yield* withTenant(
    {
      platform: "discord",
      kind: "guild",
      externalId: "1234567890",
      actor: "user-1",
    },
    Effect.gen(function* () {
      const scope = yield* TenantScope;
      const theme = Option.getOrElse(scope.configString("theme"), () => "light");
      const flag = Option.getOrElse(scope.flag("new-checkout"), () => undefined);
      const dashboard = scope.component("acme-dashboard");
      const stripe = scope.secret("stripe");

      yield* Effect.log(
        `${scope.tenant.name}: theme=${theme} checkout=${flag?.enabled} ` +
          `dashboard=${Option.isSome(dashboard)} stripe=${Option.isSome(stripe)}`,
      );
    }),
  );

  const history = yield* store.audit(installed.tenant.key);
  yield* Effect.log(history.entries.map((entry) => entry.action).join(", "));
});

NodeRuntime.runMain(program.pipe(Effect.provide(MemoryTenancy.layer())));
```

Copy this into a script with `@effect/platform-node` installed and run it with
your TypeScript runner of choice. The same program works over a durable adapter
by swapping `MemoryTenancy.layer()` for `tenantStoreLayer(adapter)`.

## What it provides

### Tenant identity

A tenant is a container, not a user and not a channel:

| Platform | Kind        | External id        |
| -------- | ----------- | ------------------ |
| Discord  | `guild`     | guild (server) id  |
| Slack    | `workspace` | team id (`T123…`)  |

Keys are canonical: `discord:guild:1234567890`, `slack:workspace:T123`. One
string identifies the tenant in stores, jobs, and audit logs. Direct messages
have no tenant, so `tenantFromDiscord({})` and `tenantFromSlack({})` return
`Option.none()` and the resolvers fail with `TenantNotResolved`.

```ts
const context = tenantFromDiscord({ guildId, userId }); // Option<TenantContext>
const record = yield* resolveDiscordTenant({ guildId, userId });
const key = tenantKeyFor(context); // branded TenantKey
```

### Per-tenant state

A `TenantRecord` holds config, flags, components, secret references, a version,
and an update time. Config values are flat scalars (`string | number | boolean`),
so nested settings use dotted keys (`"checkout.enabled"`). The store stamps
versions and timestamps; callers never write them.

Components are keys, not code. The store records which component keys a tenant
may use; application code registers the implementation, and
`scope.requireComponent(key)` fails with `ComponentNotRegistered` instead of
falling back to another tenant's component.

### Isolation by default

There are two planes:

- **Admin plane** — `TenantStore` methods take a `TenantKey`. Install, config,
  flags, components, secrets, audit, and uninstall live here.
- **Data plane** — `withTenant(context, effect)` and `TenantLayer(context)`
  provide a `TenantScope`. Every scope read is synchronous, uses only that
  tenant's snapshot, and **no scope method accepts a tenant key**.

Nested `withTenant` calls override the scope for their fiber and restore the
outer scope afterwards. A missing tenant fails; there is no default tenant and
no fallback to another record.

### Feature flags

Evaluation is deterministic and pure
(`evaluateFlag(key, flag, subject)` outside, `scope.flag(name)` inside):

1. an explicit `deny` wins (`reason: "deny"`);
2. an explicit `allow` wins (`reason: "allow"`);
3. a disabled flag is off (`reason: "disabled"`);
4. a `rollout` hashes `tenant + flag + subject` with FNV-1a into 0..99 and
   compares against the percentage (`reason: "rollout"`);
5. otherwise the flag is on (`reason: "default"`).

Same inputs always produce the same bucket, so a rollout does not reshuffle
between processes or deploys. Subjects are actor ids (`user-1`) or tenant keys;
the subject defaults to the tenant key.

### Secret references only

`SecretRef` is `{ provider, name, path? }` for `env`, `vault`,
`aws-secrets-manager`, or `cloudflare`. There is no API that accepts a raw
secret, and decoding drops excess properties, so a value smuggled into a
reference is not persisted. Resolve the value at the edge with the provider,
after the tenant has been resolved.

### Audit and bounded pages

Every install, uninstall, config change, flag change, component change, and
secret attachment appends an `AuditRecord` with tenant, action, actor (when
supplied), timestamp, record version, and the changed key names — never values.
Audit writes happen in the same adapter transaction as the record change, and
history survives uninstall.

`list` and `audit` are bounded: `limit` is clamped to 1..500 (default 50) and a
cursor pages forward. `pageLimit` clamps untrusted input.

### Concurrent updates

Mutations compare the record version and retry a bounded number of times, so
concurrent writes to disjoint config keys all land and a hot flag write does not
fail a request. Exhausting the retries surfaces `TenancyVersionConflict`.

## Storage contract

`TenantStore` is built once over a `TenancyAdapterShape`. The store owns
validation, versioning, retries, and audit stamping; an adapter only moves an
aggregate and its audit log.

```ts
interface TenancyAdapterShape {
  readonly name: string;
  load(key: TenantKey): Effect<Option<TenantRecord>, TenancyStoreError>;
  commit(change: TenantChange): Effect<void, TenancyStoreError | TenancyVersionConflict>;
  remove(removal: TenantRemoval): Effect<void, TenancyStoreError | TenancyVersionConflict>;
  page(options: TenantPageOptions): Effect<TenantPage, TenancyStoreError>;
  audit(key: TenantKey, options: TenantPageOptions): Effect<AuditPage, TenancyStoreError>;
}
```

What an adapter must guarantee:

- `load` is a primary-key read.
- `commit` and `remove` atomically compare the stored version, write the record
  (or delete it), and append the audit entries. Use one SQL transaction or a
  conditional write, and fail with `tenancyVersionConflict(key, expected, actual)`.
- `page` orders by ascending key, returns rows strictly after `cursor`, at most
  `pageLimit(limit)` rows, and sets the next cursor only when more rows exist.
- `audit` returns one tenant's entries oldest first, bounded the same way, and
  keeps them after the record is deleted.
- Never store a secret value.

A SQL sketch:

```sql
create table arona_tenants (
  key text primary key,
  version integer not null,
  tenant jsonb not null,
  config jsonb not null,
  flags jsonb not null,
  components jsonb not null,
  secrets jsonb not null,
  updated_at bigint not null
);

create table arona_tenant_audit (
  seq integer primary key,
  tenant_key text not null,
  action text not null,
  actor text,
  at bigint not null,
  version integer not null,
  keys jsonb
);
```

`commit` becomes `update ... where key = $key and version = $expected` (or an
`insert ... on conflict do nothing` for create), plus the audit insert in the
same transaction.

## Public API

- **Identity** — `TenantKey`, `TenantAddress`, `Tenant`, `tenantKeyOf`,
  `tenantKeyAddress`, `tenantKindFor`, `TenantPlatform`, `TenantKind`
- **Context** — `TenantContext`, `tenantFromDiscord`, `tenantFromSlack`,
  `tenantKeyFor`
- **Resolution** — `resolveTenant`, `resolveDiscordTenant`,
  `resolveSlackTenant`, `withTenant`, `TenantLayer`, `scopeOf`, `TenantScope`,
  `TenantScopeShape`
- **Store** — `TenantStore`, `TenantStoreShape`, `makeTenantStore`,
  `tenantStoreLayer`, `MemoryTenancy`, `TenantStoreOptions`
- **Adapter** — `TenancyAdapterShape`, `memoryAdapter`, `TenantChange`,
  `TenantRemoval`
- **State** — `TenantConfig`, `ConfigValue`, `FeatureFlag`, `FeatureFlagInput`,
  `FlagEvaluation`, `FlagRollout`, `ComponentEntry`, `ComponentInput`,
  `SecretRef`, `SecretProvider`, `TenantRecord`
- **Flags** — `evaluateFlag`, `flagBucket`
- **Audit** — `AuditRecord`, `AuditAction`, `AuditPage`
- **Paging** — `DEFAULT_PAGE_LIMIT`, `MAX_PAGE_LIMIT`, `pageLimit`,
  `TenantPage`, `TenantPageOptions`
- **Errors** — `TenancyStoreError`, `TenantNotFound`, `TenantAlreadyInstalled`,
  `TenancyVersionConflict`, `TenantNotResolved`, `FlagNotFound`,
  `ComponentNotRegistered`, `TenancyErrorCode`, `TenancyRepair`, `TenancyError`

## Agency / SaaS use case

An agency runs one bot image for twenty client Discord servers. On `/connect`
the bot installs the guild and writes `brand.name`, `brand.colour`, and
`support.channel` from the onboarding flow. Feature work ships behind a flag
that rolls out to 10% of guilds first. Client-specific integrations are
registered per tenant, so a component built for one client is invisible to the
other nineteen. Each client's API token is stored as
`{ provider: "vault", path: "clients/acme/stripe" }`, and the handler resolves it
only after `withTenant` selected the tenant.

When a client leaves, `uninstall` removes their config, flags, components, and
secret references in one write, while the audit history stays available for
billing and support. Every change records who flipped which flag, without
recording the flag's rollout internals or any secret value.

## Tests

The package covers resolution, isolation, nested scopes, flag evaluation,
install/uninstall retention, concurrent updates, bounded paging, secret-value
dropping, and property tests for flag determinism, bucket range, and rollout
monotonicity.

```sh
vpr --filter @arona/tenancy check:types
vpr --filter @arona/tenancy check:lint
vpr --filter @arona/tenancy test
vpr --filter @arona/tenancy build
```

Tests import `@arona/core` through its public exports for the shared coded-error
fields, so build `@arona/core` first in a clean tree (`vpr --filter @arona/core build`).
