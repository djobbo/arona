# Swarm build

This branch is the integration branch for the overnight product build.

## Scope

Everything in the product memo, in dependency order:

1. Integrate the existing feature branches: reliability pack, Slack parity v1,
   PostgreSQL store + production starter, durable timers, unified CLI.
2. New packages: playground, agent UI kit, tenancy, production inspector,
   monetization kit, Redis store, component kit, copilot/MCP, Telegram platform.
3. Final pass: docs, examples, parity matrix, performance, API audit, root gate.

## Worktrees

Worktrees live in `/Users/djobbo/projects/arona-worktrees/<name>` on branches
`feature/<name>`. No agent edits the main checkout. The integrator merges each
feature branch into `swarm` after its package tests pass.

## Rules

- Read `AGENTS.md`, `.agents/traits`, and `node_modules/effect/AGENTS.md`.
- Effect-native APIs only. No Promise facades, `any`, casts, or manual `_tag`
  discrimination. Typed error channels.
- Tests for every public behavior. No editing existing tests to pass.
- No committed lockfile from feature branches. The integrator runs one final
  `vp install` on `swarm`.
- Final gate: `vpr check && vpr test && vpr build`.
- Add a trait only when a rule is durable and justified; list it for review.

## Status

Updated by the integrator as branches land. See the commit history on `swarm`
for the authoritative record.
