# Deletion audit

The goal was "delete half the codebase without breaking anything". This is
what was actually safe to delete, what looks dead but is not, and what a 50%
cut would cost.

## Current size

| Area                      | Lines (`.ts`, excluding `node_modules`/`dist`) |
| ------------------------- | ---------------------------------------------: |
| `packages/core/src`       |                                          4,739 |
| `packages/discord/src`    |                                          9,264 |
| `packages/slack/src`      |                                          1,667 |
| `packages/cloudflare/src` |                                          1,164 |
| `packages/alchemy/src`    |                                            130 |
| **Total**                 |                                     **16,964** |
| of which tests            |                                          5,733 |

## Deleted in this change

| Change                                                                    | Approx. lines removed |
| ------------------------------------------------------------------------- | --------------------: |
| Gateway/Worker mount lifecycles collapsed into `session-render.ts`        |                   250 |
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
- `fieldName` is internal to `modal.ts` and is now non-exported.
- `@arona/core` / `@arona/cloudflare` / `discord.js` in `examples/alchemy` are
  runtime peers of the Alchemy binding; removing them makes the example fail
  to resolve.
- `ts-morph` is used by `src/commands/generators/command-builder.ts`.
- `sharp`/`tailwindcss` in `docs` are used by the docs build tooling.

## The remaining duplication

The two Discord wires (`serialize.ts`, `wire-json.ts`) are ~1,300 lines and
implement the same Components V2 rules twice. A full unification into a
"plan then render" pipeline could remove roughly 300–400 lines, but the
gateway profile uses `discord.js` builders and Resvg while the Worker profile
must not import either. That refactor is a separate, riskier change; the
parity property test (`wire.property.test.ts`) now fails if the rules drift.

## What a 50% cut would require

There is no 8,500-line pool of dead code. To halve the source you would have to
delete capabilities:

| Delete                                                                     |  Lines | What breaks                   |
| -------------------------------------------------------------------------- | -----: | ----------------------------- |
| `packages/slack`                                                           |  1,667 | Slack support                 |
| Worker/HTTP profile (`worker.ts`, `http.ts`, `wire-json.ts`, `cloudflare`) | ~2,900 | Serverless/Cloudflare support |
| Discord components/serializer                                              | ~5,000 | The core Discord product      |

That is not "without breaking anything". The honest options are:

1. Keep the feature set and delete duplication/tests selectively (what this
   change does).
2. Remove a capability deliberately and update the README/FEATURES, which is a
   product decision, not a refactor.

## Recommendation

Delete by capability, not by line count. The highest-value next deletion is
the duplicated wire rules, guarded by the parity test; the highest-risk
deletion is any public export that downstream bots may import.
