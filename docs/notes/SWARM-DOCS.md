# Swarm docs follow-ups

This note records what the docs worktree described and what is still moving. It
is for the integrator, not for site visitors.

## Sources used

The merged packages are documented from their package READMEs and source on
`swarm`:

- `@arona/store-postgres` — `packages/store-postgres/README.md`
- `@arona/store-conformance` — `packages/store-conformance/README.md`
- `@arona/platform-teams` — `packages/platform-teams/README.md`
- `@arona/tenancy` — `packages/tenancy/README.md`

The planned packages were read from their in-progress worktrees under
`/Users/djobbo/projects/arona-worktrees/*`. Guides for them are marked
`preview` in the sidebar:

| Guide                      | Package                    | Worktree            | Source of truth          |
| -------------------------- | -------------------------- | ------------------- | ------------------------ |
| `guides/agents`            | `@arona/agent`             | `agent-kit`         | package README           |
| `guides/workflow`          | `@arona/workflow`          | `workflow`          | source exports + tests   |
| `guides/component-kit`     | `@arona/kit`               | `component-kit`     | source exports + gallery |
| `guides/playground`        | `@arona/playground`        | `playground`        | source exports + CLI     |
| `guides/inspector`         | `@arona/inspector`         | `inspector`         | source exports           |
| `guides/copilot`           | `@arona/copilot`           | `copilot`           | source exports           |
| `guides/i18n`              | `@arona/i18n`              | `i18n`              | package README           |
| `guides/monetization`      | `@arona/monetization`      | `monetization`      | package README           |
| `guides/enterprise`        | `@arona/enterprise`        | `enterprise`        | package README           |
| `guides/arona-cloud`       | `@arona/cloud`             | `cloud`             | source exports           |
| `guides/testing-kit`       | `@arona/testing`           | `testing-kit`       | package README           |
| `getting-started/telegram` | `@arona/platform-telegram` | `platform-telegram` | package README           |

## Open follow-ups

1. **Missing READMEs.** `playground`, `inspector`, `@arona/kit`, `copilot`,
   `workflow`, and `cloud` had no README when these guides were written. The
   guides follow the exported source. When each README lands, reconcile the
   examples and remove this note from that page.
2. **Package names.** The planned pages use the names in each worktree
   (`@arona/agent`, `@arona/kit`, `@arona/testing`). Re-check against the
   integration branch before publishing; the naming traits prefer capability
   names, and `kit`/`testing` are the current names.
3. **API reference.** `docs/astro.config.mjs` still generates TypeDoc for the
   merged packages only. Add `platform-teams`, `tenancy`, and the planned
   packages once they are on `swarm`; their public entries type-check as
   packages, but TypeDoc has not been run against them here.
4. **Platform capability table.** The parity page is hand-written from the
   vocabularies. If a platform adds a control, update the matrix and the
   `capabilities` record together.
5. **Kit event delivery.** The kit's ready-made components emit typed events
   from their pure transition. The current Discord/Slack root does not document
   a root-level event stream, so the guide shows the spec-in-your-own-component
   path. If a host event hook lands, add it to `guides/component-kit`.
6. **Workflow rendering.** `command(workflow)` returns a `WorkflowMessage`, but
   the package does not ship a platform view adapter. The guide says to render
   it with the platform vocabulary and marks that as the next integration step.
7. **Examples.** `examples/approval`, `examples/poll`, and
   `examples/ticket-triage` are Discord-only and use only packages present on
   `swarm`. They are not wired to `@arona/kit` or `@arona/workflow`, which do
   not exist on this branch.
8. **Docs build duration.** `vpr --filter docs build` runs TypeDoc for ten
   packages and takes several minutes cold. It is unchanged by this work.

## Claims deliberately avoided

- No latency, throughput, or scale benchmarks. None were measured here.
- No “production-ready” claim for a preview package.
- The Telegram page says the host does not own the webhook or poller.
- The Teams page says Arona does not validate Bot Framework JWTs.
- The Slack parity row says select menus and modals are not in the current
  vocabulary; the package exposes `Blocks`, `Section`, `Text`, `Markdown`,
  `Actions`, `Button`, and `Divider`.
