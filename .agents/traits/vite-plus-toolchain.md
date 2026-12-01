---
name: vite-plus-toolchain
subject: Installation, task, and binary-runner commands in package scripts, CI
  workflows, and contributor instructions.
requirement: "Drive the toolchain through vite-plus: use `vp install` for
  dependencies, `vp run`/`vpr` for scripts and tasks, and `vp exec`/`vpx` for
  local binaries. Do not use raw pnpm/npm commands for these operations, and in
  GitHub Actions set up the toolchain with `voidzero-dev/setup-vp` instead of
  `pnpm/action-setup` plus `actions/setup-node`."
applicability: Keeps the pnpm workspace, the `packageManager` field, and flags
  owned by third-party tools (for example pkg-pr-new's `--pnpm` pack backend) as
  they are.
purpose: Keeps one pinned toolchain responsible for installs, scripts, and
  binaries so local and CI behavior stay aligned with the repository's Vite+
  setup.
---
Correction during the pkg.pr.new migration: the new workflow initially used pnpm/action-setup and pnpm install/build commands. Arona's AGENTS.md already names vp/vpr as the task runner and vp install as the dependency manager; this makes the rule explicit for CI too. Example:

```yaml
- uses: voidzero-dev/setup-vp@v1.22.0
  with:
    node-version: "26"
    cache: true
    run-install: false
- run: vp install --frozen-lockfile
- run: vpr --filter "./packages/*" build
- run: vp exec pkg-pr-new publish --pnpm "./packages/*"
```