# Local Effect checkout

This branch (`effect-ui-devtools`) develops Arona and the Effect UI devtools
together. It links a local checkout of `djobbo/effect` instead of published
packages.

## What is linked

- `effect` — a packed build of `/Users/djobbo/projects/effect/packages/effect`
  at `.tooling/effect-4.1.7.tgz`.
- `@effect/ui-devtools` — source link to
  `/Users/djobbo/projects/effect/packages/ui/devtools`.
- `@effect/ui-opentui` — source link to
  `/Users/djobbo/projects/effect/packages/ui/opentui`.

The local effect checkout is on branch `effect-ui`. Its `origin` is
`https://github.com/djobbo/effect` and its `upstream` is
`https://github.com/Effect-TS/effect`. The branch carries
`feat(ui): expose Root.snapshot and mount state for resume`, which Arona's
session resume needs.

## Why `effect` is packed, not source-linked

A source link makes Arona typecheck Effect's DOM and WebWorker source under
Arona's DOM-free `tsconfig.base.json`. Packing builds `dist` and lets Arona
typecheck the `.d.ts` files with `skipLibCheck` instead.

Devtools and opentui stay source-linked; they change often and their server /
headless entry points do not need DOM types.

## Rebuilding the packed effect

```sh
cd /Users/djobbo/projects/effect
.tooling/node_modules/.bin/tsc -b packages/effect/tsconfig.json
cd packages/effect
pnpm pack --pack-destination ../../.tooling

cd /Users/djobbo/.local/share/opencode/worktree/2bd31b/effect-ui-migration
vp install
```

Change devtools or opentui source and the next `vp check` / `vp test` /
`vp build` sees it without reinstalling.

## Returning to published packages

Before merging to `effect-ui` (and certainly before master), replace the local
specs in `pnpm-workspace.yaml`:

```yaml
effect: 4.1.7
"@effect/ui-devtools": 4.1.7
"@effect/ui-opentui": 4.1.7
```

Then run `vp install`. The `4.1.7` devtools/opentui packages must include the
`Root.snapshot` / `mount({ state })` change, or the local effect branch must be
released first.

The absolute paths in `pnpm-workspace.yaml` are machine-local. Do not merge
them to `master`; this branch is a development setup.
