# Releasing Arona

Arona publishes every package in `packages/*` at the same version. There is no
changesets tool and no per-package version: one version, one tag, one GitHub
release, one publish pass.

## The package contract

The repository contract (`scripts/repo-contract.test.ts`) audits every
`packages/*` directory, dynamically, for:

- **name** — `@arona/<directory>` (or the directory name for an executable such
  as `create-arona-app`), lowercase kebab-case.
- **version** — equal to the root `package.json` version and a valid version.
- **files** — non-empty, includes `dist`, every other entry exists (or is
  declared generated in the package's `.gitignore`, like `templates/`), nothing
  escapes the package.
- **exports / module / types** — every subpath has `types` and `import`
  conditions in `./dist`, each target has a matching `pack` entry in the
  package's `vite.config.ts`, and `module`/`types` equal the `.` export. A
  package with a `bin` and no `exports` is treated as a CLI: its bin targets
  must exist and ship.
- **README** — `README.md` exists, its first heading names the package, it has a
  section explaining why, and at least one fenced example.
- **publishability** — not private, license, description, `repository.url`,
  `"type": "module"`, a `build` script, no `file:`/`link:` dependencies, and
  workspace dependencies declared with the `workspace:` protocol.

The same checks are available to scripts through
`scripts/package-contract.ts`, so `vpr check` and the release scripts cannot
drift apart.

## Rehearse locally

```sh
vpr swarm:verify --skip-install   # install, check, test, build, then the audit
vpr publish:packages latest --dry-run
vpr release 0.0.4 --dry-run
```

`swarm:verify` composes the existing gate instead of reimplementing it: it runs
`vp install --frozen-lockfile`, `vpr check`, `vpr test`, `vpr build`, then the
package audit. `--audit-only` skips the gate.

`publish:packages --dry-run` runs the contract, plans the dependency order, and
asks pnpm to pack each package without touching the registry. It reports the
same summary a real publish prints.

## Cut a release

```sh
vpr release 0.0.4
```

`scripts/release.ts` checks that you are on `main`, clean, up to date, and that
the target is greater than the current version. It bumps the root and every
package manifest, commits, pushes, then tags `v0.0.4`. Do not bump versions by
hand in a pull request.

The tag triggers `.github/workflows/release.yml`:

1. install, check, and test;
2. validate the tag, version parity, and that every package record exists on
   npm;
3. build, publish with `latest` and trusted publishing (`--provenance`,
   `id-token: write`, no npm token), then attach tarballs to the GitHub release.

Every package must list `release.yml` as a trusted publisher on npm. To
rehearse a publish, dispatch the Release workflow: it audits, builds, and runs
the same publish plan with `--dry-run`, without touching the registry. To retry
a failed publish, re-run the tag workflow; `--skip-existing` makes that safe.

Nightly prereleases use `nightly-release.yml` with the `nightly` dist-tag. New
packages need one token bootstrap: dispatch that workflow with
`bootstrap=true` and `NPM_TOKEN`, then remove the token path from your local
environment.

## Failure reporting

`scripts/publish.ts` publishes in dependency order (workspace dependencies
first, then alphabetical), retries a failed package twice with backoff, keeps
going so one bad package does not hide the rest, and prints:

```
Publish report:
  published @arona/core@0.0.4
  failed    @arona/devtools@0.0.4 (vp pm publish packages/devtools exited with 1)
  2 package(s): 1 published, 0 skipped, 0 dry-run, 1 failed.
```

The command exits non-zero with every failed package and its last error, so the
workflow log names the package to fix.

## Release notes

Write the GitHub release body from
[`docs/notes/release-notes-template.md`](./release-notes-template.md). Keep it
short: what shipped, what moved, what broke, and how it was verified. There is
no changeset file to update.
