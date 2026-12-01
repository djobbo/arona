# Local Effect checkout

This branch (`effect-ui-devtools`) develops Arona and the Effect UI devtools
together. It links a sibling checkout of `djobbo/effect` instead of published
packages. The expected layout is:

```
projects/
  arona/
  effect/
```

## What is linked

- `effect` — a packed build at `../effect/.tooling/effect-4.1.7.tgz`.
- `@effect/ui-devtools` — `../effect/.tooling/ui-devtools`, a proxy whose
  `dist` points at `../effect/packages/ui/devtools/dist`.
- `@effect/ui-opentui` — `../effect/.tooling/ui-opentui`, a proxy whose `dist`
  points at `../effect/packages/ui/opentui/dist`.

`effect` stays packed because a live proxy made Vitest load two Effect runtime
instances and broke the Discord tests. The devtools and opentui proxies expose
the package's published `exports` against `dist`, so edits to those packages
are picked up without reinstalling. Each `dist` also has a local
`package.json` so built declarations self-resolve to `dist`, not the source
package.

The local effect checkout is on branch `effect-ui-devtools`, on top of
`effect-ui`. Its `origin` is `https://github.com/djobbo/effect` and its
`upstream` is `https://github.com/Effect-TS/effect`. `effect-ui` carries
`feat(ui): expose Root.snapshot and mount state for resume`, which Arona's
session resume needs. `effect-ui-devtools` carries the public `Watch` and
`Presentation` modules the TUI uses, plus `Renderer.control`
(`ControlledInstance`, `Dispatched`) so Arona can drive a mounted instance by
its `MessageLog` number without depending on renderer internals.

## Why the packages are built

A live `.ts` link makes Arona typecheck Effect's DOM and WebWorker source under
Arona's DOM-free `tsconfig.base.json`. The proxies point at built `dist`, so
Arona typechecks `.d.ts` with `skipLibCheck` instead.

## Rebuilding

```sh
../effect/.tooling/build.sh
```

The script builds `effect`, `@effect/ui-devtools`, and `@effect/ui-opentui`,
then rewrites declaration specifiers from `.ts` to `.js`. Devtools and opentui
changes are live immediately: Arona's next `vp check` / `vp test` / `vp build`
sees the new `dist`.

After changing `effect` core, repack it and reinstall:

```sh
(cd ../effect/packages/effect && pnpm pack --pack-destination ../../.tooling)
vp install
```

The effect checkout has local `node_modules` symlinks to Arona's installed
`effect`, `@effect/*`, `@opentui/core`, `vite`, `esbuild`, and `@types/node` so
the build can resolve them. Those symlinks are machine-local; recreate them if
the checkouts move.

## Web viewer

The DevTools server serves `packages/ui/devtools/dist/viewer.html`. Build it
once (and after viewer changes):

```sh
cd ../effect/packages/ui/devtools
node scripts/build-viewer.mjs
```

The local devtools proxy's `dist` link picks it up; open the server URL in a
browser.

## Returning to published packages

Before merging to `effect-ui` (and certainly before master), replace the local
specs in `pnpm-workspace.yaml`:

```yaml
effect: 4.1.7
"@effect/ui-devtools": 4.1.7
"@effect/ui-opentui": 4.1.7
```

Then run `vp install`. The `4.1.7` devtools/opentui packages must include the
`Watch` / `Presentation` / `Root.snapshot` changes, or the local effect branch
must be released first.

The relative paths assume `arona` and `effect` are sibling checkouts. Do not
merge this development wiring to `master`.
