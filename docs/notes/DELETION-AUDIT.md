# Deletion audit

The goal was "delete half the codebase without breaking anything". This is
what was actually safe to delete, what looks dead but is not, and what a 50%
cut would cost.

## Current size

| Area                                    | Lines (`.ts`, excluding `node_modules`/`dist`) |
| --------------------------------------- | ---------------------------------------------: |
| `packages/core/src`                     |                                          4,739 |
| `packages/platform-discord/src`         |                                          9,264 |
| `packages/platform-slack/src`           |                                          1,667 |
| `packages/store-cloudflare/src`         |                                          1,164 |
| `packages/platform-discord-alchemy/src` |                                            130 |
| **Total**                               |                                     **16,964** |
| of which tests                          |                                          5,733 |

## Deleted in this change

| Change                                                                    | Approx. lines removed |
| ------------------------------------------------------------------------- | --------------------: |
| Gateway/Worker mount lifecycles collapsed into `render/session.ts`        |                   250 |
| Duplicate `RootClient`/`clientOf`/host wiring in both render entry points |                    90 |
| Test fakes moved out of `store.test.ts` into one module                   |                    70 |
| Dead self-assignment and redundant spreads found by lint                  |                     5 |

Literal clone detection dropped from **4.85% → 3.21%** of tokens.

## Looks dead, is not

`knip` reports 12 unused exports and 7 unused dependencies. Most are
deliberate:

- `serializeMessage`, `buildModal`, `serializeJsonMessage`,
  `buildJsonModal`, `mountJsonMessage` are public/test seams. The wires use
  them indirectly and the property tests call both sides directly.
- `MessageSessionStore` re-exported from `@arona/core/node` is the documented
  Node entry point.
- `fieldName` is internal to `wire/modal.ts` and is now non-exported.
- `@arona/core` / `@arona/store-cloudflare` / the Discord transport packages in `examples/alchemy` are
  runtime peers of the Alchemy binding; removing them makes the example fail
  to resolve.
- `ts-morph` is used by `src/commands/generators/command-builder.ts`.
- `sharp`/`tailwindcss` in `docs` are used by the docs build tooling.

## The remaining duplication

The two Discord wires (`wire/node.ts`, `wire/json.ts`) now share one JSON
implementation. The Node profile adds Resvg/file encoding; the Worker profile
stays URL-only. The parity property test (`wire/property.test.ts`) still fails
if the rules drift.

## What a 50% cut would require

There is no 8,500-line pool of dead code. To halve the source you would have to
delete capabilities:

| Delete                                                                |  Lines | What breaks                   |
| --------------------------------------------------------------------- | -----: | ----------------------------- |
| `packages/platform-slack`                                             |  1,667 | Slack support                 |
| Worker/HTTP profile (`worker/`, `http/`, `wire/`, `store-cloudflare`) | ~2,900 | Serverless/Cloudflare support |
| Discord components/serializer                                         | ~5,000 | The core Discord product      |

That is not "without breaking anything". The honest options are:

1. Keep the feature set and delete duplication/tests selectively (what this
   change does).
2. Remove a capability deliberately and update the README/FEATURES, which is a
   product decision, not a refactor.

## Recommendation

Delete by capability, not by line count. The highest-value next deletion is
the duplicated wire rules, guarded by the parity test; the highest-risk
deletion is any public export that downstream bots may import.
