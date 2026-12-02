# Effect main snapshots and patches

Arona needs Effect APIs that are not released to npm yet: `Root.snapshot`,
`mount({ state })`, `Renderer.control`, and the public `Watch`, `Presentation`
and `Control` entry points of `@effect/ui-devtools`. Until they land upstream,
this branch depends on an Effect `main` snapshot from
[pkg.pr.new](https://pkg.pr.new/~/Effect-TS/effect) and applies its own changes
with `pnpm patch`.

## What is linked

`pnpm-workspace.yaml` pins both packages to the same Effect-TS/effect commit:

```yaml
effect: https://pkg.pr.new/Effect-TS/effect/effect@83ea661b2
"@effect/ui-devtools": https://pkg.pr.new/Effect-TS/effect/@effect/ui-devtools@83ea661b2
```

pkg.pr.new publishes every `main` push. The long URL form is required for the
scoped package because `@effect/ui-devtools` is not on npm.

The patches are registered under `patchedDependencies`:

- `patches/effect@4.1.7.patch` adds `Root.snapshot`, `mount({ state })`,
  `Renderer.control`, and the runtime and serializer wiring.
- `patches/@effect__ui-devtools@4.1.7.patch` adds the `Control`,
  `Presentation`, and `Watch` entry points, the `Resume` session field, and the
  `/rpc` route.

Both patches are applied by a normal `vp install`. Nothing in Arona points at
a sibling checkout at build time.

## Bumping the snapshot

The patch is generated from built `dist` files, so it is tied to the commit it
was made against. Bump both URLs and regenerate both patches together:

1. In the sibling `djobbo/effect` checkout, rebase the local branches on
   `upstream/main` and fix any conflicts.

   ```sh
   cd ../effect
   git fetch upstream main
   git rebase upstream/main effect-ui
   git rebase effect-ui effect-ui-devtools
   ```

2. Build the changed packages the way the snapshot build does: strip internal
   declarations, run TypeScript, then Babel (`annotate-pure-calls`) and rewrite
   `.ts` declaration specifiers to `.js`.

   ```sh
   cd ../effect
   sed -i '' 's/"stripInternal": false/"stripInternal": true/' tsconfig.base.json
   .tooling/node_modules/.bin/tsc -b packages/effect/tsconfig.json
   .tooling/node_modules/.bin/tsc -b packages/ui/devtools/tsconfig.json
   sed -i '' 's/"stripInternal": true/"stripInternal": false/' tsconfig.base.json
   node_modules/.bin/babel packages/effect/dist \
     --plugins babel-plugin-annotate-pure-calls --out-dir packages/effect/dist --source-maps
   node_modules/.bin/babel packages/ui/devtools/dist \
     --plugins babel-plugin-annotate-pure-calls --out-dir packages/ui/devtools/dist --source-maps
   find packages/effect/dist packages/ui/devtools/dist -name '*.d.ts' -print0 |
     xargs -0 perl -pi -e '
       s/(from\s+"[^"]+)\.ts"/$1.js"/g;
       s/import\("([^"]+)\.ts"\)/import("$1.js")/g;
       s/declare module "([^"]+)\.ts"/declare module "$1.js"/g;
     '
   ```

   `node_modules/effect` must point at the local `effect` build while the
   devtools package builds (the `.tooling/effect` proxy does this). If Babel is
   not installed in the checkout, run the same command from a temporary
   `@babel/cli`, `@babel/core` and `babel-plugin-annotate-pure-calls` install.

3. Confirm pkg.pr.new has the snapshot, then update both commit URLs. Remove
   the old patches first: pnpm applies `patchedDependencies` during install, and
   the old patch will not match the new snapshot.

   ```sh
   curl -sI https://pkg.pr.new/Effect-TS/effect/effect@<commit> | head -1
   curl -sI https://pkg.pr.new/Effect-TS/effect/@effect/ui-devtools@<commit> | head -1
   # update both URLs and clear patchedDependencies, then:
   vp install
   ```

   A freshly pushed `main` commit can return 404 until the snapshot workflow
   finishes; pin the newest commit that returns 200 for both packages.

4. Refresh each patch. `pnpm patch` extracts the installed snapshot; replace
   the changed `dist` files (`.js`, `.d.ts`, and their maps), then commit the
   patch.

   ```sh
   pnpm patch effect@4.1.7 --edit-dir /tmp/effect-patch
   # copy dist/ui/Renderer.* and dist/ui/internal/{runtime,serialize}.*
   pnpm patch-commit /tmp/effect-patch

   pnpm patch @effect/ui-devtools@4.1.7 --edit-dir /tmp/devtools-patch
   # copy dist/{Control,Presentation,Watch,index}.* and dist/internal/{control,server}.*
   pnpm patch-commit /tmp/devtools-patch
   ```

5. Run the gate: `vpr check && vpr test && vpr build`.

If the patch fails to apply, the snapshot moved enough that the built files
changed. Regenerate the patch rather than editing it by hand.

## Returning to published packages

When the APIs land in a release, delete `patchedDependencies`, remove
`patches/`, and replace both catalog entries with the released versions:

```yaml
effect: 4.2.0
"@effect/ui-devtools": 4.2.0
```

Then run `vp install`.

## Web viewer

`@effect/ui-devtools` serves `dist/viewer.html`. The pkg.pr.new snapshot
includes the viewer built from `main`, so no local viewer build is needed.
