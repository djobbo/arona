# Swarm build report

Status: complete on `swarm`. Everything below is merged, formatted, typechecked,
tested, and built locally. No versions were bumped, no tags were created, and
nothing was pushed to a remote. A later full-repo review is recorded in
`docs/notes/REVIEW-2026-12-13.md`.

## Scale

- 30 workspace packages under `packages/*`
- 11 runnable examples under `examples/*`
- 893 generated documentation pages
- 123 commits over `main`, 841 files and 98,467 insertions
- 29 worktrees/branches remain for review (list at the end)

## What shipped

### Runtime and UI

- **`@arona/core`** — durable component timers (`after`/`every`/`at`) persisted
  with the session; reliability primitives (retry, rate-limit awareness,
  idempotency, single-flight, backpressure, drain, render budgets); hardened
  interaction ids and session lifecycle.
- **`@arona/agent`** — durable agent UX: status/progress, tool calls, approvals,
  artifacts, citations, handoff; Discord and Slack presentation; approval
  idempotency and stale-decision handling.
- **`@arona/workflow`** — schema-first durable workflows with tasks, human steps,
  retries, timeouts, guarded transitions, compensation, and recovery.
- **`@arona/kit`** — reusable pagination, confirm, poll, approval, wizard,
  settings, state panel, SLA, and triage patterns for Discord and Slack.
- **`@arona/i18n`** — typed dictionaries, locale resolution, plurals, Intl
  formatting, missing-key reporting, and platform-neutral markup.
- **`@arona/tenancy`** — tenant identity, config, flags, components, secret
  references, audit, and isolated scopes for Discord/Slack installs.

### Platforms

- **`@arona/platform-discord`** — reliability-aware HTTP interactions, signature
  freshness, session binding, dedupe/replay, REST token redaction, Worker path.
- **`@arona/platform-slack`** — full Block Kit parity v1: headers, context,
  images, inputs, modals, selects, pickers, overflow, radio/checkbox groups,
  slash commands, view submission/close, external select options.
- **`@arona/platform-teams`** — Adaptive Cards vocabulary, invoke routing,
  message target/root, Bot Framework transport interface.
- **`@arona/platform-google-chat`** — Cards v2 vocabulary, action routing,
  message target/root, transport interface.
- **`@arona/platform-telegram`** — text/Markdown, inline keyboards, callback
  routing, edit-in-place, 64-byte callback encoding, Bot API transport.

### Stores

- **`@arona/store-sqlite`**, **`@arona/store-cloudflare`** (D1/KV),
  **`@arona/store-postgres`**, **`@arona/store-redis`**,
  **`@arona/store-dynamodb`** — durable session stores with CAS, leases, expiry,
  paging, sweep, and timers.
- **`@arona/store-conformance`** — shared lifecycle, paging, lease, and
  differential property suite for every adapter.
- **`@arona/testing`** — cross-platform harness, record/replay, fake clock and
  scheduler, payload snapshots, generators, and contract tests.

### Developer tooling

- **`@arona/cli`** — `arona create`, `dev`, `preview`, `doctor`, `deploy`;
  compatibility shims for `create-arona-app` and `arona-devtools serve`.
- **`@arona/playground`** — no-token browser playground with Discord/Slack
  side-by-side rendering, interaction replay, state/payload inspection, and
  shareable URLs.
- **`@arona/copilot`** — deterministic spec-to-component mapper, component
  catalog, tree validator, payload explainer, serializer-error repair, handler
  migration, and MCP-shaped tool dispatcher.
- **`@arona/devtools`** — time travel, dispatch, timer visibility, MCP endpoint.
- **`@arona/bench`** — seeded micro-benchmark harness and measured core
  optimizations (fingerprint 1.84x, node walk/text 3.6–3.8x, memory-store paging
  3.9x; ratios from the same process).
- **`create-arona-app`** — compatibility shim delegating to `@arona/cli`.

### Production and business

- **`@arona/inspector`** — bounded event buffer, redaction, session/error/latency
  queries, alert evaluation, JSON API, and a plain HTML dashboard.
- **`@arona/cloud`** — projects/apps/environments, deploy/rollback, usage
  metering, plan limits, invoice preview, auth, HTTP API, OpenAPI export.
- **`@arona/monetization`** — plans, SKUs, grants, trials, entitlements, billing
  provider port, Discord Premium Apps mapping, and Discord/Slack paywalls.
- **`@arona/marketplace`** — manifest validation, semver resolution, install
  plans, integrity, search, revenue math, and registry HTTP API.
- **`@arona/enterprise`** — RBAC, OIDC/SAML ports, hash-chained audit log,
  redaction, residency, retention, and field-encryption ports.
- **`@arona/deploy-cloudflare`** — chat-agnostic Cloudflare deployment recipe.
- **`examples/production`** — PostgreSQL gateway with Docker, migrations,
  health/readiness endpoints, OTel, and graceful shutdown.

## Cross-branch integration fixes

- Slack parity changed the root interaction union and `views` API; the testing
  harness was updated with modal coverage.
- Durable timers added a session ledger; DynamoDB was updated to persist it.
- Security hardening and reliability both touched HTTP interaction handling; the
  final path uses one authoritative dedupe/replay path plus a durable
  `lastInteractionId` backstop, with no global semaphore.
- Release publishing and the CLI both own publish order; dependency-ordered
  planning won, and the compatibility shim remains last.
- Private `@arona/bench` is allowed by the publish contract and excluded from
  publishing.
- Docs navigation reconciled timers/reliability with the new product groups.

## Verification

Run from the repository root:

```sh
vpr check
vpr test
vpr build
```

Final gate on the merged tree:

- `vpr check` — **0 errors**, 2,410 unstable-API warnings.
- `vpr test` — **205 files passed, 2 skipped; 1,257 tests passed, 4 skipped**.
- `vpr build` — **41/41 tasks successful**, 899 documentation pages.
- Package contract — **30 packages match 0.0.3**; audit passes.
- Publish dry run — **29 public packages**, dependency-ordered, 0 failed;
  private `@arona/bench` is excluded.
- `@arona/cloud` SQL history was run three times consecutively after the
  deterministic-ordering fix.

Additional checks:

```sh
vp test scripts/package-contract.test.ts scripts/repo-contract.test.ts
vpx scripts/publish.ts latest --dry-run
vpr --filter @arona/bench test          # ARONA_BENCH=1 for the suite
```

`vpr check:fallow` is advisory and still reports public-API exports, intentional
duplicate component names across platform-specific kit modules, and a few stale
suppressions. It is not part of the required gate.

## Known gaps

These are honest boundaries, not hidden failures:

- **Slack:** no App Home/shortcuts, chained modals, `response_url` responder,
  file/rich-text input, or multi-select initial values for external selects.
- **Teams:** no Bot Framework JWT validation or OAuth/token management; the
  transport is intentionally thin.
- **Google Chat:** webhook JWT verification and root registry are application
  concerns.
- **Telegram:** no inbound receiver/polling loop, media, files, commands, or
  modals; replies only.
- **Stores:** PostgreSQL, Redis, and DynamoDB conformance runs use fakes/local
  SQLite; live-service integration jobs still need to run in CI. MySQL is not a
  target dialect.
- **Cloud:** no deploy runner, DNS verification, or unique-MAU deduplication;
  plan-limit check and write are separate operations.
- **Inspector:** in-memory buffer only, no auth/TLS, no alert cooldown, polling
  dashboard.
- **Playground:** buttons dispatch; selects/modals render but need
  platform-specific fake payloads. Entry module loads once.
- **CLI:** `preview` supports Discord and Slack, not Teams/Telegram; doctor does
  not yet check PostgreSQL/Teams/tenancy.
- **Workflow:** compensation is at-most-once; a crash after claim can leave a
  `compensating` run.
- **Marketplace:** no artifact hosting/signing; search is table-scan.
- **Enterprise:** real OIDC/SAML/KMS adapters are ports, not implementations.
- **Monetization:** deterministic fake and generic external transport only; no
  live Stripe/vendor adapter.
- **Tenancy:** memory adapter only; durable adapters are a documented contract.
- **i18n:** `t` is synchronous and missing keys are collected synchronously.
- **Agent:** platform renderers are built and tested against fakes; live wire
  mounting is user-supplied.

## Review notes

- `docs/notes/SECURITY-AUDIT.md` — threat model, findings, fixes, residual risk.
- `docs/notes/SWARM-DOCS.md` — documentation follow-ups.
- `docs/notes/RELEASING.md` — release flow and package contract.
- `docs/notes/PERFORMANCE.md` — benchmark method, hardware, wins, non-wins.
- No new trait was saved. The security agent proposed
  `verify-and-dedupe-platform-interactions`; it is awaiting approval in the
  Traits MCP. Review it before accepting.
- All warning noise is the repo's existing `unstable-api-usage` diagnostics plus
  a small number of fallow advisories.

## Worktrees for review

`/Users/djobbo/projects/arona-worktrees/<name>` on `feature/<name>`:

`agent-kit`, `cloud`, `component-kit`, `copilot`, `docs`, `enterprise`, `i18n`,
`inspector`, `integrate-cli`, `integrate-postgres`, `integrate-reliability`,
`integrate-security`, `integrate-slack`, `integrate-timers`, `marketplace`,
`monetization`, `performance`, `platform-google-chat`, `platform-teams`,
`platform-telegram`, `playground`, `release`, `security-audit`,
`store-dynamodb`, `store-redis`, `tenancy`, `testing-kit`, `workflow`.

## Suggested next steps

1. Review the diff on `swarm` and the security audit.
2. Decide on the security trait proposal.
3. Run live PostgreSQL/Redis/DynamoDB conformance jobs and one real Slack/Teams
   smoke test.
4. Pick the next wedge: Slack App Home parity, agent UI live integrations, or
   Arona Cloud deploy runner.
