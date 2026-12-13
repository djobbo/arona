# Security audit — Arona swarm

Date: 2026-12-11. Branch: `feature/security-audit`, based on `swarm`
(`f878d87`). This was a source audit of the code shipped on `swarm`, not a
penetration test of a running deployment.

## Scope

Audited packages:

- `@arona/core` — component/host runtime, message targets, sessions, leases,
  SQL store, telemetry, Vite supervision.
- `@arona/platform-discord` — gateway and HTTP transports, Ed25519 receiver,
  interaction acknowledgement, components, modal values, Resvg wire.
- `@arona/platform-slack` — HTTP receiver (HMAC), Socket Mode, Web API, Block
  Kit serialization.
- `@arona/store-sqlite`, `@arona/store-cloudflare` — session persistence and
  migrations.
- `@arona/deploy-cloudflare`, `@arona/devtools`, `create-arona-app` — deploy
  and developer surfaces.
- Workspace dependency and patch configuration.

Remote branches were compared with `git rev-list --count swarm..<branch>`.
`origin/slack` is a pre-swarm prototype under `packages/slack` and is not on
`swarm`; `origin/docs-next`, the `origin/agent/*` snapshots and `gh-pages` add
docs or history, not runtime code. Every local `feature/<name>` branch used by
the swarm (including `feature/tenancy`) pointed at `swarm`, so there was no
unmerged tenancy code to review. Findings about tenant boundaries below are
therefore about the architecture the integration will inherit, not code that
already exists on another branch.

## Assets and trust boundaries

| Asset                                             | Why it matters                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Discord bot token                                 | Full control of the application (messages, commands, guild reads).                      |
| Discord interaction token                         | 15-minute bearer credential for one interaction; appears in webhook URL path segments.  |
| Slack bot/app tokens                              | Full Web API and Socket Mode access.                                                    |
| Session `props` and `state`                       | Application data, often user or tenant data; used to rebuild a message after a restart. |
| Session ownership (id, message id, guild/channel) | Decides which UI a press may mutate.                                                    |
| Store contents                                    | SQLite/D1/JSON authority for resumable messages.                                        |
| Build/deploy pipeline                             | Patched dependencies and beta infrastructure packages run with the app's privileges.    |

Boundaries:

1. **Internet → HTTP handler.** Untrusted bytes, headers and body. Discord is
   authenticated with Ed25519 (`X-Signature-Ed25519` over
   `timestamp + body`); Slack with HMAC-SHA256 (`v0:timestamp:body`) and a
   five-minute window.
2. **Platform → interaction routing.** The custom/action id is attacker-visible
   in every rendered message. It is a routing key, not a capability.
3. **Session store → component props/state.** The store is assumed trusted; a
   tampered row must still not grant authority beyond routing to a registered
   component.
4. **Arona → platform REST/media.** Requests carry tokens; URLs in components
   are fetched by Discord/Slack, not by Arona.
5. **Developer → DevTools.** Local inspector/control endpoint, no token.

Assumptions: TLS terminates correctly in front of the handler; bot/app secrets
are delivered through the platform's secret store; SQLite/D1 are not writable by
untrusted tenants; the host process is not already compromised.

## Threat model

| Threat                             | Actor                                                | Entry point      | Impact if unmitigated                                   |
| ---------------------------------- | ---------------------------------------------------- | ---------------- | ------------------------------------------------------- |
| Forged interaction                 | Internet                                             | HTTP handler     | Mutate a message or run a command without Discord.      |
| Replayed signed request            | Anyone who captured a request (proxy, log, edge)     | HTTP handler     | Repeat a command/button action; duplicate side effects. |
| Duplicate delivery                 | Discord retry/proxy                                  | HTTP handler     | Double increment, double purchase, duplicate post.      |
| Cross-message/cross-tenant routing | User with a copied custom id, or a multi-tenant host | custom id        | Drive another message's/session's UI.                   |
| Session race                       | Two workers/processes                                | lease/store      | Lost update or state fork.                              |
| Crash/stale writer                 | Restarted process                                    | lease/store      | Interleaved writes to one message.                      |
| Token leak                         | Logs, telemetry, error reporters                     | error `cause`    | Reuse a bot/interaction credential.                     |
| Forged/oversized id                | Internet                                             | custom id parser | Unbounded keys, store amplification, map churn.         |
| Request flood / slowloris          | Internet                                             | HTTP handler     | Exhaust worker concurrency before authentication.       |
| Store tampering                    | Compromised DB/tenant                                | session row      | Inject props/state into a mounted component.            |
| Supply chain                       | Upstream package/patch                               | install/build    | Code execution with bot credentials.                    |

## Findings

Severity uses impact × reachability on `swarm` as audited. "Fixed" means the
change is in this worktree with a regression test.

### H1 — Replayed or duplicated interactions ran the handler again (High, fixed)

**Evidence.** `MessageSession.lastInteractionId` was declared and persisted
(`packages/core/src/session/schema.ts:43`,
`packages/core/src/session/sql.ts:31`) but nothing wrote or read it.
`runInteraction` dispatched every interaction that reached the root
(`packages/platform-discord/src/render/session.ts`), and the HTTP receiver has
no unconditional dedupe. Discord retries and captured-request replay therefore
re-executed component updates and REST follow-ups.

**Impact.** Double increments, duplicate posts, duplicate purchases or other
side effects; replay remains possible while the interaction token lives and,
for session state, after it expires because the state machine runs before the
platform rejects the response.

**Fix.**

- `runInteraction` now reads the session inside the lease and returns after
  acknowledging the press when `lastInteractionId` already equals the incoming
  interaction id; a successful commit stores that id
  (`packages/platform-discord/src/render/session.ts:243-315`).
- `handleSessionInteraction` short-circuits the same case before resuming a
  root (`packages/platform-discord/src/client/core.ts:369-375, 405-412`).
- The lease makes the check race-safe across workers; the `lastInteractionId`
  write is part of the CAS update.
- **Integrated with the reliability pack.** The HTTP receiver already
  deduplicates by interaction id (`Reliability.SingleFlight`) and replays the
  first response. The two layers now compose instead of competing: the ledger
  is the authoritative process-local delivery path (a duplicate never starts
  work), and `lastInteractionId` is the durable backstop for a cold process or
  a second isolate whose ledger is empty. Both use the platform interaction id,
  and the lease check remains authoritative when both workers race.
  `packages/platform-discord/src/http/security-reliability.test.ts` proves a
  duplicate replays the response, a replay on a cold ledger is still refused,
  and a concurrent duplicate runs once.

**Tests.** `packages/platform-discord/src/render/session-replay.test.ts`
(repeated id runs once and records the id; a different id still runs) and
`packages/platform-discord/src/client/security.test.ts` ("acknowledges a
duplicate delivery without re-running the handler").

**Residual.** Command and autocomplete interactions do not have a session
record, so a duplicate delivery inside the freshness window can still run a
command twice. That is an application-level idempotency concern; see M3.

### H2 — Discord signatures had no freshness check (High, fixed)

**Evidence.** `verifyDiscordSignature` verifies Ed25519 over
`timestamp + body` but never compares the timestamp with the current time
(`packages/platform-discord/src/transport/signature.ts:32-59`). Slack already
enforces ±5 minutes (`packages/platform-slack/src/transport/http.ts:49`).

**Impact.** A captured signed request stays valid forever. Even though the
interaction token expires, the handler executes command/component code before
the platform rejects the response, so business effects repeat.

**Fix.** `createInteractionsHandler` now rejects a request whose
`X-Signature-Timestamp` is more than five minutes from the wall clock, by
default (`packages/platform-discord/src/http/handler.ts:48, 100-106, 334-353`).
`maxSignatureAgeMs: false` is the explicit opt-out for a runtime that enforces
replay protection upstream. The check uses the wall clock, not the Effect test
clock, because the header is minted by Discord. `Interactions.layer` and
`worker()` inherit the default.

**Tests.** `packages/platform-discord/src/http/security.test.ts` (stale signed
request → 401, fresh → 200, opt-out accepted) plus the existing signature tests
in `http.test.ts`.

**Residual.** A request captured and replayed inside the same five-minute
window is still accepted unless it is a session interaction (H1) or the
application dedupes its own command effects (M3). A host with >5 minutes of
clock skew rejects all interactions; that is the intended trade-off and is
documented in the option.

**Test-fixture note.** `packages/platform-discord/src/http/http.test.ts`
previously signed with a frozen 2023 timestamp. It now derives the timestamp
from `Date.now()`; no assertion was changed. This was required for the new
default, not to hide a failure.

### H3 — Session interactions were not bound to their platform message (High, fixed)

**Evidence.** `handleSessionInteraction` loaded a session from the parsed
custom id and resumed/dispatched it (`packages/platform-discord/src/client/core.ts:395-430`)
without comparing the stored `session.message` reference
(`MessageSession.message`, `packages/core/src/session/schema.ts:38`) with the
interaction's `message`, `channel_id` or `guild_id`. The custom id embeds a
random session id, but that id is visible in the message components, and a
multi-tenant host or a component copied onto another message can address the
same session.

**Impact.** Cross-message and, once tenancy lands, cross-tenant control of a
resumable message. The press also fell through to the client-wide custom-id
index when routing was refused, which could reach the same root by a second
path.

**Fix.** Before resuming or dispatching, a session interaction must match the
stored message id; stored channel/guild ids must also match when both sides
have them (`packages/platform-discord/src/client/core.ts:329-366`). A mismatch
is acknowledged and treated as handled, so it does not fall through to the
global index (`packages/platform-discord/src/client/core.ts:405-418`). Records
without an attached message stay permissive for compatibility.

**Tests.** `packages/platform-discord/src/client/security.test.ts` ("rejects a
custom id replayed onto another message", and the positive same-message case).

**Residual.** The store still has no application/tenant namespace. If one
process or one D1/SQLite database serves multiple bot applications, two
applications share the session table and the `findByMessage` index. A future
tenancy layer must prefix keys or add an application/guild column and scope
`findByMessage`/`listActive`. This is a design follow-up (M5).

### H4 — One slow request blocked every interaction in `Interactions.layer` (High, fixed)

**Evidence.** `Interactions.layer` wrapped the whole handler in
`Semaphore.makeUnsafe(1)` / `lock.withPermits(1)` (previously
`packages/platform-discord/src/http/handler.ts:388-392`). The permit covered
body reading and signature verification, so one unauthenticated client that
trickled a body (or one slow component) serialized every other interaction for
the process. There was no body-read timeout.

**Impact.** Trivial denial of service for the serverless/Vercel path that uses
`Interactions.layer`; Discord's three-second acknowledgement budget is missed
for all users.

**Fix.** Removed the process-wide lock. Requests are independent Effects; the
session lease and each root's semaphore already serialize shared state
(`packages/platform-discord/src/http/handler.ts:419-430`). The reliability
pack's admission gate replaces it as a bound: body reading and signature
verification happen outside the gate, and the gate's default concurrency is 8
(`capacity` 64), so a slow interaction does not starve the others while the
process still caps admitted work and sheds the rest with `429`.

**Tests.** `packages/platform-discord/src/http/security.test.ts` ("does not let
one slow request block a second interaction") starts a blocked command and
requires a PING to complete while it is still in flight.

**Residual.** A single slow body still occupies one fiber until the runtime's
request timeout (Cloudflare/Node), and up to 1 MiB is buffered before
authentication. A per-request body deadline would be a further hardening; it is
not required for correctness once requests are concurrent.

### M1 — Interaction tokens were retained in Discord REST error causes (Medium, fixed)

**Evidence.** `DiscordRestError` stored the raw provider error as `cause`
(`packages/platform-discord/src/transport/rest.ts:167-175`). `dfx` surfaces
Effect `HttpClientError`s for transport failures; Effect redacts headers and
query strings but **not** path segments. The interaction token lives at
`/webhooks/<application>/<token>/…`. Logging the cause (for example
`Effect.logError("Discord session interaction failed", cause)` at
`packages/platform-discord/src/render/session.ts:408`) printed the token in the
request URL. Reproduced with Effect's default logger:

```
TransportError: Transport: boom (GET https://discord.com/api/v10/webhooks/123/SUPERSECRETTOKEN/messages/@original)
```

**Impact.** Anyone with log/telemetry access can reuse a live interaction token
(15 minutes) to post or edit as the application; longer-lived log retention
turns it into a lasting credential leak.

**Fix.** The REST boundary now replaces the provider cause with a redacted
message and drops the provider object, so the unredacted request is no longer
reachable through `cause.request` (`packages/platform-discord/src/transport/rest.ts:158-170, 187`).

**Test.** `packages/platform-discord/src/transport/rest-redaction.test.ts`.

**Residual.** Components and application code receive `interaction.token` by
design (`packages/platform-discord/src/http/interaction.ts:523-525`); a handler
that logs it still leaks it. The framework no longer does.

### M2 — Interaction id parsing accepted unbounded inputs (Medium, fixed)

**Evidence.** `parseInteractionId` used
`/^ar1\.([A-Za-z0-9_-]+)\.([0-9a-z]+)\.(.+)$/s`
(`packages/core/src/session/schema.ts:307`). A custom id from the platform could
carry a multi-megabyte session id or key into a store lookup or map key.

**Impact.** CPU/memory amplification and avoidable store pressure from a
syntactically valid but hostile id. Signature verification limits who can send
one, but the parser is also a public API used by hosts and tools.

**Fix.** Bounded session id (1–64), base-36 version (1–11 characters, enough for
`Number.MAX_SAFE_INTEGER`), and key (1–200; Discord's whole `custom_id` cap is
100 and Slack's `action_id` cap is 255). The codec still round-trips every
value the property test generates (`packages/core/src/session/schema.ts:307-316`).

**Tests.** `packages/core/src/session/interaction-id.test.ts`; the existing
`interaction id codec` properties in `packages/core/src/invariants.property.test.ts`.

**Residual.** Session ids are still routing keys, not secrets; H3 is the
authority check.

### M3 — Command/autocomplete replay is still application-owned (Medium, residual)

Commands have no session row, so H1's durable `lastInteractionId` does not
cover them. The H2 window limits captured replays to five minutes, but a
duplicate delivery inside that window still runs the handler twice. The
framework cannot know which command effects are idempotent. Recommendation:
document it and let commands opt into an application idempotency key (for
example the interaction id) in their own store. No code change in this pass to
avoid inventing a second, incomplete idempotency store.

### M4 — Slack duplicate delivery and unbounded interaction queue (Medium, residual)

The Slack HTTP receiver acknowledges after `onInteraction` finishes, so a
handler slower than Slack's three-second budget can be retried and run twice
(`packages/platform-slack/src/transport/http.ts:201-213`). Socket Mode publishes
interactions on an unbounded `EventHub` (`packages/platform-slack/src/transport/socket-mode.ts:402-404`).
Both require a valid Slack signature/token, so this is an authenticated
availability/correctness concern rather than an anonymous DoS. Slack has no
session store today, so there is no durable idempotency key to use. Follow-up:
acknowledge before the handler and bound the interaction queue.

### M5 — No tenant/application namespace in the session store (Medium, residual)

`MessageSessionStore` is keyed only by session id; `findByMessage(messageId)`
and `listActive()` are process-wide (`packages/core/src/session/schema.ts:217-285`).
This is correct for one bot per store, which is what the current examples
deploy. It is not sufficient for a multi-tenant host or a shared database.
Recommendation for the tenancy integration: scope every key and index by
application id (and ideally guild id), add the tenant to `MessageSessionSchema`,
and make the custom-id resolver reject a session whose tenant does not match the
interaction's application. H3 already blocks cross-message routing but is not a
tenant boundary.

### M6 — Beta infrastructure and patched dependencies (Medium, residual)

`xstate` `6.0.0-beta.8`, `@xstate/effect` `1.0.0-beta.4`, and
`@alchemy.run/*` `2.0.0-beta.88` are pre-release packages
(`pnpm-workspace.yaml:71-112`). `effect@4.2.0` and `@effect/ui-devtools@4.2.0`
are patched in-tree (`patches/`). Versions are pinned through the catalog and
`vp install` reports that the lockfile passes the supply-chain policy, but the
patches run with full build/test privileges and the beta packages run at deploy
time. Recommendation: review patch contents on every Effect bump (the catalog
comment already says to regenerate both patches together), keep
`pnpm-lock.yaml` the only install input in CI (`ci:install --frozen-lockfile`),
and treat a change to `patches/` as a security-sensitive review.

The workspace defines `minimumReleaseAgeExclude` entries but no
`minimumReleaseAge` value; new upstream releases are therefore eligible
immediately. Root configuration is out of scope for this worktree; the
integrator should decide whether to enable a minimum release age.

### L1 — DevTools is unauthenticated by design (Low)

`arona-devtools serve` exposes `/rpc`, `/control` and the inspector on
`127.0.0.1` with no token (`packages/devtools/src/control.ts:291-345`,
`packages/devtools/src/cli/index.ts`). The upstream server documents "there is
no token: any local user can connect". That is acceptable for a developer
tool; do not bind it to a non-loopback interface or expose it through a tunnel.
It can dispatch messages and paint state, and the inspector can show props and
models, so it must never run next to production secrets.

### L2 — Outbound attachments and SVG canvases trust the application (Low)

`toFile` builds a `File` from any `AttachmentData` without a size cap
(`packages/platform-discord/src/transport/rest.ts:83-94`), and the Node wire
passes SVG markup to Resvg in-process
(`packages/platform-discord/src/wire/node.ts:9-17`). Both inputs come from the
application's component tree, not from a request body. An app that interpolates
untrusted user text into an SVG or attaches an unbounded buffer can exhaust
memory or expose the native SVG parser. Follow-up: document "component content
is trusted markup" and consider a byte cap on attachments. No inbound file
upload endpoint exists in Arona; Discord/Slack own the upload boundary.

### L3 — Telemetry accepts caller-supplied values verbatim (Low)

`cleanAttributes` stringifies every non-null attribute and does not redact
strings (`packages/core/src/telemetry.ts:143-158`). `Redacted` values serialize
as `"<redacted>"`, and framework spans use constant attributes, so there is no
framework leak. Application code that passes a raw token or user content as a
span attribute will export it. Recommendation: document that span attributes
must be low-cardinality and non-sensitive; wrap secrets in `Redacted`.

## Areas reviewed with no confirmed finding

- **Ed25519/HMAC implementation.** Discord uses `crypto.subtle.verify` after
  hex-decoding both key and signature; malformed hex or a missing subtle
  implementation returns `false`. Slack compares through Effect `Mac.verify`
  with the raw header timestamp and body, and rejects a stale or non-hex
  signature before parsing. Slack's bare-hex acceptance (without `v0=`) is
  harmless because the MAC still has to match.
- **SQL injection.** Session SQL uses Effect SQL tagged templates or
  `unsafe` with `?` parameters and constants only
  (`packages/core/src/session/sql.ts:205-398`); the table and column lists are
  literals. No user value is interpolated into SQL text.
- **SSRF.** Arona never fetches a component URL. Discord/Slack fetch media and
  link URLs after Arona sends them; `deploy-cloudflare` fetches the application
  handler; DevTools targets loopback. Resvg renders a string and does not
  resolve remote images with the current options. Configurable base URLs
  (`DiscordRest.apiBase`, `SlackApi.baseUrl`, OTLP endpoints) are deployment
  configuration, not request input.
- **Deserialization.** SQLite/D1 rows go through
  `Schema.decodeUnknownEffect(MessageSessionSchema)` and `Renderer` validates
  the recorded state; unknown/invalid state is rebuilt from `init`. `props` is
  deliberately `Schema.Unknown`, so an application that exposes `decodeProps`
  must validate it. `parseStored` validates the file-store envelope and
  `encodeURIComponent` prevents path traversal in session ids
  (`packages/core/src/session/file.ts:39-69`).
- **Session/lease races.** `acquire`/`renew`/`release` are owner-checked;
  `update` checks version and lease owner in the same conditional `UPDATE`
  (`packages/core/src/session/sql.ts:292-338`) or the same `Ref.modify`
  (`packages/core/src/session/memory.ts:107-195`); renewal runs in a scoped
  fiber and the lease is released in `ensuring`. The memory store also refuses
  an eventual-consistency store for leases via `asStrongStore`. No lost-update
  path was found.
- **HTTP body handling.** The Discord receiver rejects a declared
  `content-length` over the limit and independently stops the stream at the
  limit, then decodes once; JSON is parsed only after a valid signature.
  `parseRawInteraction` validates the envelope with `Schema`.

## Verification

Run from `/Users/djobbo/projects/arona-worktrees/security-audit`:

```
vpr --filter @arona/core test                     # 94 passed, 2 skipped
vpr --filter @arona/core check:types              # clean
vpr --filter @arona/core build                    # clean
vpr --filter @arona/platform-discord test         # 126 passed
vpr --filter @arona/platform-discord check:types  # clean
vpr --filter @arona/platform-discord check:lint   # clean (warnings only)
vpr --filter @arona/platform-discord build        # clean
vpr test                                          # 320 passed, 2 skipped
```

The first `vpr test` run under the build load produced two 5-second property-test
timeouts (`invariants.property.test.ts` and the Cloudflare conformance test);
both passed on an immediate rerun with no changes. They are existing timed
properties, not new tests, and the flake is noted for the integrator.

## Integration verification

Merged into `swarm` (reliability pack + unified testing kit present) on
`feature/integrate-security`. The merge kept the reliability pack's HTTP
dedupe, admission gate, drain and failure replies, and added the signature
freshness window, the session/message binding check, the durable
`lastInteractionId` record, REST cause redaction and the bounded interaction-id
parser. The admission gate's default concurrency is 8 so slow work stays
independent (H4); the gate remains bounded and sheds beyond capacity.

```
vpr --filter @arona/core test                     # 141 passed, 2 skipped
vpr --filter @arona/platform-discord test         # 137 passed
vpr --filter @arona/platform-discord check:types  # clean
vpr test                                          # 940 passed, 3 skipped
```

`packages/platform-discord/src/http/security-reliability.test.ts` covers the
combined behavior: response replay, cold-cache durable idempotency, a
cross-message refusal that is still replayed, concurrent duplicate coalescing, a
shed response that is not cached, and a stale signature rejected before dedupe.

## Residual risk summary

1. A command/autocomplete replay inside the five-minute window is still
   application-owned (M3).
2. Slack handler retries and the unbounded interaction queue remain (M4).
3. The store has no tenant namespace; tenancy must add one (M5).
4. A request body can occupy one fiber until the runtime timeout; there is no
   framework-level body deadline (H4 residual).
5. Pre-release infrastructure and in-tree patches remain supply-chain exposure
   (M6).
6. Interaction tokens are still exposed to component code by design; telemetry
   attributes are only as safe as their callers (M1/L3).
7. Resvg/SVG and attachment buffers are trusted application input (L2).
