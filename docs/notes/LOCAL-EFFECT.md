# Effect releases and patches

Arona needs Effect UI APIs that the published `4.2.0` release does not ship
yet: `Root.snapshot`, `mount({ state })`, `Renderer.paint`, and the public
`Control`, `Presentation` and `Watch` entry points of `@effect/ui-devtools`.
This branch depends on the published packages and applies those changes with
`pnpm patch`.

## What is linked

`pnpm-workspace.yaml` pins Effect `4.2.0`, `@effect/ui-devtools` `4.2.0`, and
the companion packages at the same release:

```yaml
effect: 4.2.0
"@effect/platform-node": 4.2.0
"@effect/ai-openai": 4.2.0
"@effect/ai-typesafe": 4.2.0
"@effect/ui-devtools": 4.2.0
```

The patches are registered under `patchedDependencies`:

- `patches/effect@4.2.0.patch` adds `Root.snapshot`, `mount({ state })`,
  `Renderer.paint` with its `Recorded` and `Painted` models, and the
  `serialize.mute` export the paint runtime uses.
- `patches/@effect__ui-devtools@4.2.0.patch` adds the `Control`,
  `Presentation`, and `Watch` entry points, the `Resume` session field, the
  `/rpc` route, and registers a watcher before replaying sessions.

Both patches are applied by a normal `vp install`. Nothing in Arona points at
a sibling checkout at build time.

`Renderer.instance` and `ControlledInstance` shipped in `4.2.0`, so Arona
projects a mounted root onto its host-neutral control contract with that API;
do not reintroduce a vendored `Renderer.control` in the patch. The projection
lives in `packages/core/src/message/control.ts`.

## Bumping the release

The patches are generated from built `dist` files, so they are tied to the
release they were made against. Bump both packages and regenerate both patches
together:

1. In the sibling `djobbo/effect` checkout, fetch the release tag and branch
   from it, then cherry-pick the Arona UI commits from the previous branch
   (currently `arona-4.2.0`) and fix any conflicts. The old control-surface
   commit is no longer needed because `Renderer.instance` ships upstream.

   ```sh
   cd ../effect
   git fetch upstream --tags
   git switch -c arona-<version> effect@<version>
   git cherry-pick <snapshot> <watch> <watcher-fix> <rpc> <resume> <paint>
   ```

2. Build the changed packages the way the release build does: strip internal
   declarations, run TypeScript, then Babel (`annotate-pure-calls`). The
   declaration files must keep `.ts` specifiers so the patch only shows the
   API additions.

   ```sh
   cd ../effect
   sed -i '' 's/"stripInternal": false/"stripInternal": true/' tsconfig.base.json
   .tooling/node_modules/.bin/tsc -b packages/effect/tsconfig.json packages/ui/devtools/tsconfig.json
   sed -i '' 's/"stripInternal": true/"stripInternal": false/' tsconfig.base.json
   node_modules/.bin/babel packages/effect/dist \
     --plugins babel-plugin-annotate-pure-calls --out-dir packages/effect/dist --source-maps
   node_modules/.bin/babel packages/ui/devtools/dist \
     --plugins babel-plugin-annotate-pure-calls --out-dir packages/ui/devtools/dist --source-maps
   ```

   `node_modules/effect` must point at the local `effect` build while the
   devtools package builds (the `.tooling/effect` proxy does this), and
   `node_modules/@effect/platform-node` must be the matching release. If Babel
   is not installed in the checkout, install `@babel/cli`, `@babel/core` and
   `babel-plugin-annotate-pure-calls` in a temporary directory and run them
   from there.

3. Remove `patchedDependencies` and the old patches first, update the catalog,
   then install.

   ```sh
   # update both catalog entries and clear patchedDependencies, then:
   vp install
   ```

4. Refresh each patch. `pnpm patch` extracts the installed package; replace the
   changed `dist` files (`.js`, `.d.ts`, and their maps), then commit the patch.
   Rewrite `.js` specifiers back to `.ts` in the copied declarations so the
   patch does not churn every import.

   ```sh
   pnpm patch effect@<version> --edit-dir /tmp/effect-patch
   # copy dist/ui/Renderer.* and dist/ui/internal/{runtime,serialize}.*
   pnpm patch-commit /tmp/effect-patch

   pnpm patch @effect/ui-devtools@<version> --edit-dir /tmp/devtools-patch
   # copy dist/{Control,Presentation,Watch,index}.* and dist/internal/{control,server}.*
   pnpm patch-commit /tmp/devtools-patch
   ```

5. Run the gate: `vpr check && vpr test && vpr build`.

If a patch fails to apply, the release moved enough that the built files
changed. Regenerate the patch rather than editing it by hand.

## Removing the patches

When the APIs land in a release, delete `patchedDependencies`, remove
`patches/`, bump both catalog entries, and run `vp install`. Switch Arona's
control projection to whatever control API the release ships.

## Web viewer

`@effect/ui-devtools` serves `dist/viewer.html`. The published package includes
the viewer, so no local viewer build is needed.
