# `@arona/monetization`

Schema-first plans, entitlements, trials, grants, billing providers, and
paywalls for Arona bots.

Arona ships the host, routing, sessions, and transport for free. This package is
for the optional business layer around them: a Pro plan, a longer memory
window, priority support, or a team seat. It does not replace Arona's core
runtime and it does not hide pricing logic inside a UI component.

## Why

- **Schema first.** Plans, SKUs, grants, trials, and entitlement rows are
  `Schema` values, so a catalog can be validated at startup and persisted
  without ad-hoc JSON types.
- **Idempotent by construction.** Grants and revokes key off a provider
  idempotency key. A duplicate webhook, a retried provider sync, or two
  concurrent interactions converge to one row.
- **Expiry is a read concern.** Revoked and expired rows stay for audit, but
  `entitlementsFor` only returns access that is valid at the supplied instant.
- **Typed denial, ready to render.** `requireEntitlement` fails with
  `EntitlementDenied`, which already contains platform-neutral paywall content.
- **Explicit platform degradation.** Discord gets a Components V2 paywall.
  Slack gets Block Kit sections, mrkdwn comparison text, and a reported list of
  what Slack cannot express.

## Install

```sh
vp install @arona/monetization
```

The package depends on `effect` and the two platform packages it renders for.

## Define a catalog

```ts
import { feature, plan, sku, usd } from "@arona/monetization";

export const features = [
  feature({
    id: "interaction-routing",
    name: "Interaction routing",
    core: true,
  }),
  feature({
    id: "long-memory",
    name: "Long memory",
    description: "Keep 90 days of conversation context",
    core: false,
  }),
  feature({
    id: "priority-support",
    name: "Priority support",
    core: false,
  }),
];

export const free = plan({
  id: "free",
  name: "Free",
  price: usd(0),
  interval: "month",
  entitlements: [{ feature: "interaction-routing" }],
});

export const pro = plan({
  id: "pro",
  name: "Pro",
  price: usd(1200), // $12.00, minor units
  interval: "month",
  entitlements: [
    { feature: "interaction-routing" },
    { feature: "long-memory", limit: 90 },
    { feature: "priority-support" },
  ],
  trialDays: 7,
});

export const proMonthly = sku({
  id: "sku-pro-monthly",
  planId: "pro",
  provider: "stripe",
  externalId: "price_pro_monthly",
  kind: "subscription",
  active: true,
});
```

Plans are packaging, SKUs are provider prices, and entitlements are the
features a plan grants. A feature can carry a numeric allowance, such as a
memory window in days or messages per month.

## Store and entitlements

```ts
import { Effect } from "effect";
import { EntitlementStore, MemoryStore, requireEntitlement } from "@arona/monetization";

const program = Effect.gen(function* () {
  const store = yield* EntitlementStore;

  yield* store.putPlan(free);
  yield* store.putPlan(pro);
  yield* store.putSku(proMonthly);

  yield* store.grant({
    subject: "user-42",
    idempotencyKey: "stripe:sub_123",
    planId: "pro",
    entitlements: pro.entitlements,
    source: "provider",
    grantedAt: Date.now(),
  });

  const access = yield* requireEntitlement({
    subject: "user-42",
    feature: "priority-support",
  });
  return access;
});

const runnable = program.pipe(Effect.provide(MemoryStore.layer()));
```

`MemoryStore` is a `Ref`-backed store with subject indexes, for tests and
single-process bots. `SqlStore` is the SQL-agnostic adapter: it uses `effect/sql`
templates, so the same implementation runs on SQLite, D1, or Postgres.

```ts
import { SqlStore } from "@arona/monetization";
import { SqliteClient } from "@effect/sql-sqlite-node";

const layer = SqlStore.layer().pipe(
  Layer.provide(SqliteClient.layer({ filename: "arona.sqlite" })),
);
```

Both stores expose the same interface:

| Operation                 | Contract                                                                   |
| ------------------------- | -------------------------------------------------------------------------- |
| `grant`                   | One grant per `idempotencyKey`; replay returns the existing row.           |
| `revoke` / `revokeByKey`  | Idempotent; a second revoke keeps the first `revokedAt`.                   |
| `startTrial` / `endTrial` | One trial per subject and plan; replay returns the existing row.           |
| `entitlementsFor`         | Active grants and trials merged by feature, expired rows excluded.         |
| `sweepExpired`            | Marks expired grants and trials for operators; repeated sweeps are no-ops. |
| `recordEvent`             | Returns `false` for a replayed provider webhook id.                        |

## Plan gating and paywalls

`requireEntitlement` returns the `Entitlement` on success. On failure it fails
with `EntitlementDenied`, whose `paywall` field is a `PaywallContent` value.

```ts
import { Effect } from "effect";
import { EntitlementDenied, requireEntitlement } from "@arona/monetization";
import { DiscordPaywall } from "@arona/monetization";
import * as Discord from "@arona/platform-discord";

const Premium = Discord.component({
  name: "PremiumPanel",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    DiscordPaywall(h, {
      content: paywallContent,
      onUpgrade: undefined, // or a message from your component
      accentColor: "#5865f2",
    }),
});

const handle = (subject: string) =>
  requireEntitlement({
    subject,
    feature: "priority-support",
    featureCatalog: features,
    upgradeUrl: "https://example.com/billing",
  }).pipe(
    Effect.catchTag("EntitlementDenied", (denial) =>
      Effect.succeed({ denied: true, paywall: denial.paywall }),
    ),
  );
```

For Slack, use `SlackPaywall` with the same content. Both renderers compose the
platform's existing components (`Container`, `Text`, `Section`, `Markdown`,
`Button`, `Actions`, `Blocks`) rather than inventing a parallel UI language.

### Trial reminder

```ts
const access = yield * requireEntitlement({ subject, feature: "long-memory" });
const reminder = content.trial; // { daysRemaining, endsAt, expired }
```

A trial is a first-class row. An active trial grants its plan's features until
`expiresAt`; ending it early makes the next check fail with reason
`"trial-expired"`, and the paywall includes the trial reminder.

## Provider contract

```ts
interface BillingProviderShape {
  readonly name: string;
  readonly createCheckout: (
    input: CheckoutRequest,
  ) => Effect.Effect<CheckoutSession, BillingProviderError>;
  readonly fetchEntitlements: (
    subject: string,
  ) => Effect.Effect<ReadonlyArray<ProviderEntitlement>, BillingProviderError>;
  readonly parseWebhook: (
    request: WebhookRequest,
  ) => Effect.Effect<ReadonlyArray<BillingEvent>, BillingProviderError>;
}
```

Providers normalize to `ProviderEntitlement` and `BillingEvent`; the store never
sees a vendor payload. `syncProviderEntitlements` pulls the current rows and
applies them idempotently. `processWebhook` applies a delivery and counts a
replayed event as a duplicate instead of granting twice.

### Deterministic fake

```ts
import { fakeBillingProvider } from "@arona/monetization";

const provider =
  yield *
  fakeBillingProvider({
    skus: [proMonthly],
    entitlements: [],
  });
const checkout =
  yield *
  provider.createCheckout({
    subject: "user-42",
    skuId: "sku-pro-monthly",
  });
// checkout.id === "checkout_1", deterministic URL, no network
```

### Discord Premium Apps

`syncDiscordEntitlements(config, entitlements, now)` maps Discord's entitlement
snapshot to normalized rows. Configure the Discord SKU ids:

```ts
const result = syncDiscordEntitlements(
  {
    applicationId: "app-id",
    skus: [
      {
        skuId: "discord-sku-id",
        planId: "pro",
        entitlements: [{ feature: "priority-support" }],
      },
    ],
  },
  discordEntitlements,
  Date.now(),
);
```

Deleted and ended entitlements map to revocations; unknown SKUs, other
applications, missing subjects, and malformed timestamps are returned in
`result.skipped` rather than silently granting access.

### External provider adapter

`externalBillingProvider` maps a vendor's SKUs to plans while the application
owns the transport. There is no vendor SDK dependency and no network code in
this package:

```ts
const provider = externalBillingProvider({
  name: "acme",
  plans: [free, pro],
  skus: [acmeProSku],
  transport: {
    createCheckout: (input) => acme.createCheckout(input),
    listEntitlements: (subject) => acme.listEntitlements(subject),
    parseWebhook: (request) => acme.verifyAndParse(request),
  },
});
```

## Platform degradation

The renderers report what they changed instead of pretending both platforms are
the same:

| Platform | Paywall                                                                  | Reported degradation                                   |
| -------- | ------------------------------------------------------------------------ | ------------------------------------------------------ |
| Discord  | Components V2 container, sections, accent color, link or interaction CTA | Plan/feature limits and text chunking                  |
| Slack    | Block Kit sections, mrkdwn comparison, Actions CTA                       | No table block, plan/feature limits, block-count limit |

```ts
const degradations = slackPaywallDegradations(content);
// [{ code: "slack.feature-comparison-text", message: "Slack has no table block..." }]
```

Use the report to log a trimmed catalog or to choose a shorter plan list for
very large catalogs.

## Pricing and packaging examples

- **Free**: host, routing, commands, and sessions. Always free.
- **Pro $12/month**: longer memory, priority support, higher per-interaction
  allowance.
- **Team $49/month**: shared seats, audit log export, multiple workspaces.
- **One-time add-on**: extra monthly interactions or a branded theme pack.
- **Trial**: 7 days of Pro, represented as a `Trial` row with its own expiry.

Keep the catalog small enough for one platform message. Discord is comfortable
with 3–5 plans; Slack is comfortable with 2–3 plans plus a short comparison.

## Ethical note: do not gate core Arona features

This package is for optional value, not for holding the bot hostage. Do not put
a paywall in front of the host, interaction routing, basic commands, session
persistence, transport, or any feature a user needs to run the bot they already
installed.

- Mark infrastructure features `core: true` and keep them in the free plan.
- Gate capacity, retention, support response, or extra surfaces instead.
- A denied interaction should always explain what is missing and offer an
  upgrade path; it should not break the bot.
- Never remove access silently. Revocations and expiries are auditable rows.

The catalog `Feature.core` flag exists so a catalog review can catch accidental
gating. The README example keeps `interaction-routing` in the free plan for the
same reason.

## Tests

The package tests cover:

- grant and revoke idempotency, including concurrent grants
- lazy expiry, trial start/end, sweep, and duplicate event ids
- plan gating, typed denial, and paywall content
- fake checkout, provider sync, and duplicate webhook delivery
- Discord Premium Apps mapping and skip reasons
- Discord and Slack rendering plus explicit degradation reports

```sh
vpr --filter @arona/monetization check:types
vpr --filter @arona/monetization check:lint
vpr --filter @arona/monetization test
vpr --filter @arona/monetization build
```
