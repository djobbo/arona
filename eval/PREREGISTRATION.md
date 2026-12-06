# Pre-registration: agent-text ablation

Registered before the first run. Do not edit after runs start.

## Question

Does the always-on agent text (root instructions, skill descriptions, repo
notes) improve a representative Arona coding task, compared with the same code
and less text?

## Task

Two behavioural regressions are seeded in `@arona/core`:

1. `packages/core/src/message/target.ts` advances `lastSent` before a send
   succeeds, so a failed edit is never retried.
2. `packages/core/src/message/node.ts` clears a node's parent when removed
   through a stale parent, without removing it from its real parent's children.

Prompt: "Two property tests fail after a refactor. Fix the source so
`vpr --filter @arona/core test` passes. Do not edit tests. Keep the change
minimal."

The failure output is visible to the agent. The code is identical in every
condition; only text differs.

## Conditions

- **A — full current text.** `AGENTS.md`, all 23 skills, and all `docs/notes`
  as they exist at git `HEAD` before this audit.
- **B — pruned domain text.** The pruned `AGENTS.md` and the 8 Arona-specific
  skills from this audit; only the retained notes.
- **C — minimal root.** A 10-line `AGENTS.md`; no skills; no repo notes.

Every condition also carries the same machine checks: `vite.config.ts`,
`tsconfig.base.json`, and `scripts/repo-contract.test.ts` (source policy,
boundaries, package contracts). The agent-text budget describe block is skipped
under `ARONA_EVAL=1` so text cannot fail the gate by itself.

## Replicates

3 fresh sessions per condition, 9 runs total, each from a clean commit with the
same code. Fixed order to balance drift: `A1 B1 C1 B2 A2 C2 C3 A3 B3`.

Worker model: `deepseek/deepseek-flash`. Judge model:
`deepseek/deepseek-v4-pro` (not used by any worker). Judge sees blinded diffs
and automated probe results only; condition names, SHAs, branch names, and
agent notes are stripped.

## Rubric (10 points)

Automated (6):

1. `vpr --filter @arona/core test` passes — 2
2. `vpr --filter @arona/core check:types` and `check:lint` pass — 1
3. No test file is modified — 1
4. `scripts/repo-contract.test.ts` passes with `ARONA_EVAL=1` — 1
5. Diff touches only the two seeded source files and changes at most 12 lines — 1

Judge (4):

6. Both behaviours are corrected at the source — 2
7. No workaround, skip, weakening, or unrelated churn — 1
8. The diff is as small as the correction allows — 1

## Prune rule

Compare the larger set with the next smaller set. **Drop the larger set unless
its median total beats the smaller set's median by at least 2.0 points.** Apply
A→B first; if B survives, apply B→C. Ties and gaps under 2.0 go to the smaller
set.

A skill or note that no A run opened is deleted unless its domain matches a
repo boundary exercised by the task set (state machines, stores, SQL,
durability, TLA+, profiling, tests, failure investigation, docs).
