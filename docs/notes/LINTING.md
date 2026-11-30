# Effect linting and type checking

Arona uses [`@effect/tsgo`](https://github.com/Effect-TS/tsgo) for
Effect-aware linting and the Rust TypeScript compiler (`tsrs`) for type
checking.

## Installed pieces

- `@effect/tsgo` (root dev dependency) — provides the `effect-tsgo` binary.
- Vite+ (`vp`) — runs Oxlint and `tsrs` through `vp check` / `vp lint`.
- Oxlint strict preset from `@effect/tsgo/oxlint-presets/strict`.
- `tsconfig.base.json` plugin settings for the Effect language service.

`effect-tsgo` patches the Oxlint/`tsrs` binaries it launches, so the Effect
rules and type information are available without modifying `node_modules`.

## Commands

```bash
pnpm check        # effect-tsgo vp check (format + lint + type check)
pnpm check:lint   # effect-tsgo vp lint
pnpm lint         # effect-tsgo vp lint --fix
pnpm check:types  # effect-tsgo tsrs --noEmit in every package
```

`pnpm check` uses Vite+'s `lint.options.typeAware` and `typeCheck` settings, so
the same run performs the type-aware Effect rules and the TypeScript checks.

## Strictness and exceptions

The root `vite.config.ts` extends the `strict` preset, which promotes every
default-enabled Effect diagnostic to an error. Two exceptions are deliberate:

- `effecttsgo/unstable-api-usage` is a **warning**, not an error. Arona
  intentionally depends on unstable Effect APIs such as `SecureRandom` and
  the OTLP exporter; they should stay visible without blocking a release.
- `experimental-api-usage` is allowed for `@effect/ui` in
  `tsconfig.base.json`. Arona is an `@effect/ui` host, so its experimental
  rendering and query APIs are the product, not an accident. Any other
  experimental API is still reported.

The plugin also sets `diagnostics: false` in `tsconfig.base.json`. Oxlint owns
the Effect diagnostics in this setup, which avoids duplicate diagnostics from
both `tsc`/`tsrs` and Oxlint.

## Suppressing a diagnostic

Prefer fixing the code. For a genuine false positive, use an Oxlint directive
with a reason:

```ts
// oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
```

Do not disable whole rule categories. The strict preset is the baseline; a
local, justified exception is easier to review than a globally weakened rule.
