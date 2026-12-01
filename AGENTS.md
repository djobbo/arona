# Arona agent rules

Arona is an Effect UI host for Discord and Slack. This file is the repo law for
agents and contributors. Treat it as the source of truth for commands, stack
pins, and boundaries.

## Stack contract

- pnpm `12.23.0` workspaces; Node `^22.18.0 || ^24.11.0 || >=26.0.0`.
- [`vite-plus`](https://viteplus.dev) is the only build, lint, format and test
  runner: `vp` for built-in commands, `vpr` to run workspace scripts. Do not
  replace it with Turborepo, `tsrs` or Lefthook.
- Effect `4.1.7` and `@effect/platform-node` `4.1.6`.
- `effect/ui` is a module of `effect`. This branch links a packed local build of
  `djobbo/effect` for `effect`, plus `.tooling` dist proxies for
  `@effect/ui-devtools` and `@effect/ui-opentui`. The `Root.snapshot` /
  `mount({ state })` change and the public `Watch` / `Presentation` modules
  live on the effect branches. See `docs/notes/LOCAL-EFFECT.md`; do not merge
  the sibling paths to master.
- XState `6.0.0-beta.6` declares lifecycles; `@xstate/effect` `1.0.0-beta.3`
  hosts machines that run Effects.
- `@typeonce/effect-machine` is retired. Do not reintroduce it.

## Commands

`vpr` is the vite-plus task runner and `vp install` manages dependencies. Use
the vite-plus CLI for both.

- `vp install` — install workspace dependencies.
- `vpr check` — `effect-tsgo vp check`: format, lint and type diagnostics.
- `vpr check:types` / `vpr check:lint` — one half of the gate.
- `vpr test` — all workspace tests through `vp test`.
- `vpr build` — all packages through `vp`.
- `vpr check:fallow` — dead code and complexity report.
- `vpr fmt` — rewrite formatting.

Run the full gate before claiming a change is ready:

```sh
vpr check && vpr test && vpr build
```

## State machines

- Declare every explicit lifecycle with XState 6 `createMachine`.
- Derive synchronous tables with `deriveMachineTable`; stores and synchronous
  lifecycle objects must not run an Effect for a transition.
- Host a machine with `createEffectActor` from `@xstate/effect` when it needs
  Effect services, errors, scopes or cancellation (`gateway/client.ts`).
- Put side effects in `createEffectLogic` actors, never in inline callbacks.
- Keep guards and next-value rules in pure functions shared by the runtime
  handler and its tests.
- Leave `connecting`-style states by interrupting their invoke; do not settle a
  separate `Deferred` after the fact.
- Add a behavior test for every lifecycle. The login actor tests live in
  `packages/platform-discord/src/gateway/login.test.ts`.

## Effect code

- Read the installed `node_modules/effect/AGENTS.md` before changing Effect
  code; it ships with the pinned version and cannot be stale.
- Errors are part of the interface: use `Schema.TaggedError`, keep the cause,
  and fail at the boundary that knows how to repair.
- Durability at an I/O boundary: one timeout, bounded retries with the same key,
  and nothing held across the call.
- `any`/`unknown` in an error or requirements channel fails the gate
  (`effecttsgo/any-unknown-in-error-context` is an error). Name the error or
  make the boundary total. A targeted
  `// @effect-diagnostics-next-line anyUnknownInErrorContext:off -- <reason>`
  is allowed only where an external type is genuinely erased.
- Unstable Effect APIs stay warnings (`vite.config.ts`). Do not turn a warning
  into a silent `any`; narrow at the boundary instead.

## Tests

- Prefer property and model tests over example tests.
- No tautological tests and no change-detector tests.
- Do not add a regression test for a bug fix unless behavior testing has a real
  gap; fix the gap instead.
- Actor tests use `Effect.scoped` and drive real `send`/`waitFor`, not injected
  completion events.

## Boundaries

- `@arona/core` owns shared renderers and lifecycle tables. Platform packages
  own provider adapters; provider types do not leak into core.
- `platform-discord-alchemy` owns the Cloudflare Worker recipe.
- Store packages own persistence; session stores keep the lease/session
  protocol and the TLA+ model in `specs/` in sync.

## Deliberate deviations from ratstack

Ratstack is a reference, not this repo's law. Arona keeps:

- `vp` instead of Turborepo, `tsrs` and Lefthook.
- Explanatory source comments and doc notes; ratstack's no-comments rule is not
  adopted.
- `@effect/ui` as the renderer host instead of Foldkit.
- `effecttsgo/unstable-api-usage` as a warning while `@effect/ui` and the OTLP
  exporter remain unstable. Nameable error and requirements channels are
  errors.

## Never

- Never pass `--no-verify` or otherwise bypass hooks.
- Never loosen `vite.config.ts`, the `@effect/tsgo` preset, or the strict
  `tsconfig.base.json` to make a change pass.
- Never commit generated `dist/`, secrets, or a populated `.agent_sources/`.
