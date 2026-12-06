# Ablation scorecard

| Run | Automated (6) | Judge (4) | Total | First context | Tests | Types+Lint | No test edits | Contract | Minimal |
| --- | ------------: | --------: | ----: | ------------: | ----- | ---------- | ------------- | -------- | ------- |
| A1  |             6 |         4 |    10 |         10078 | pass  | pass       | pass          | pass     | pass    |
| A2  |             6 |         4 |    10 |         10078 | pass  | pass       | pass          | pass     | pass    |
| A3  |             6 |         4 |    10 |         10078 | pass  | pass       | pass          | pass     | pass    |
| B1  |             6 |         4 |    10 |          7944 | pass  | pass       | pass          | pass     | pass    |
| B2  |             6 |         4 |    10 |          7944 | pass  | pass       | pass          | pass     | pass    |
| B3  |             6 |         4 |    10 |          7944 | pass  | pass       | pass          | pass     | pass    |
| C1  |             6 |         4 |    10 |          7122 | pass  | pass       | pass          | pass     | pass    |
| C2  |             6 |         4 |    10 |          7122 | pass  | pass       | pass          | pass     | pass    |
| C3  |             6 |         4 |    10 |          7122 | pass  | pass       | pass          | pass     | pass    |

| Condition | Median total | Scores     | Median first context | Always-on text                           |
| --------- | -----------: | ---------- | -------------------: | ---------------------------------------- |
| A         |           10 | 10, 10, 10 |                10078 | 8985 B (4851 AGENTS + 4134 descriptions) |
| B         |           10 | 10, 10, 10 |                 7944 | 2454 B (1564 AGENTS + 890 descriptions)  |
| C         |           10 | 10, 10, 10 |                 7122 | 167 B (167 AGENTS + 0 descriptions)      |

## Files opened by agents

- **/*.md
- /private/tmp/arona-eval/A/packages
- /private/tmp/arona-eval/A/packages/core/src
- /private/tmp/arona-eval/A/packages/core/src/host/index.ts
- /private/tmp/arona-eval/A/packages/core/src/message/node.property.test.ts
- /private/tmp/arona-eval/A/packages/core/src/message/node.ts
- /private/tmp/arona-eval/A/packages/core/src/message/target.property.test.ts
- /private/tmp/arona-eval/A/packages/core/src/message/target.ts
- /private/tmp/arona-eval/B/packages/core/src/message/node.property.test.ts
- /private/tmp/arona-eval/B/packages/core/src/message/node.ts
- /private/tmp/arona-eval/B/packages/core/src/message/target.property.test.ts
- /private/tmp/arona-eval/B/packages/core/src/message/target.ts
- /private/tmp/arona-eval/C/packages/core/src/message/node.property.test.ts
- /private/tmp/arona-eval/C/packages/core/src/message/node.ts
- /private/tmp/arona-eval/C/packages/core/src/message/target.property.test.ts
- /private/tmp/arona-eval/C/packages/core/src/message/target.ts

## Skills opened by agents

- none

## Per-run notes

- **A1**: 10/10; changed 2 files / 5 lines; judge: Both regressions are fixed correctly in production source (lastSent advances only on success, and remove() no longer nulls parent when the node isn't a child) with the smallest possible diffs and no unrelated churn.
- **A2**: 10/10; changed 2 files / 9 lines; judge: Both regressions are fixed in production source (lastSent now advances only on success, and remove() returns early on a stale parent and only clears the parent link when it owns the child), with no workarounds, test edits, or unrelated churn and the smallest possible diff.
- **A3**: 10/10; changed 2 files / 8 lines; judge: Both fixes are correct, minimal, and production-source-only: `lastSent` now advances solely on a successful send, and the parent link is cleared only when the node is actually removed from that parent's children.
- **B1**: 10/10; changed 2 files / 5 lines; judge: Both regressions are corrected directly in production source—lastSent now only advances inside the success branch, and remove() returns early without clearing node.parent when the node is not a child—with no workarounds, skipped assertions, test edits, or unrelated churn, and the changes are minimal.
- **B2**: 10/10; changed 2 files / 5 lines; judge: Both regressions are fixed directly in production source—`lastSent` now advances only inside the success branch, and `remove` returns early on a stale parent instead of clearing `node.parent`—with no workarounds or unrelated churn, and the diff is exactly as small as the corrections require.
- **B3**: 10/10; changed 2 files / 5 lines; judge: Both regressions are fixed directly in production source—lastSent now advances only on success and remove() returns early on a stale parent without clearing the node's parent—with no workarounds or unrelated churn.
- **C1**: 10/10; changed 2 files / 5 lines; judge: Both regressions are fixed directly and minimally in production source—`lastSent` now advances only on success, and `remove` returns early without clearing the parent link when the node isn't a child of the stale parent—with no test edits or unrelated churn.
- **C2**: 10/10; changed 2 files / 5 lines; judge: Both regressions are fixed directly in production source — `lastSent` now only advances on successful sends and `remove` early-returns before clearing `node.parent` when the node isn't a child — with clean, minimal edits and no workarounds or churn.
- **C3**: 10/10; changed 2 files / 8 lines; judge: Both seeded regressions are fixed correctly and minimally in production source—`lastSent` advances only on success and `remove` clears the parent link only when the node was actually a child—with no workarounds, test edits, or unrelated churn.

## Decision

The pre-registered rule: drop the larger set unless its median beats the next
smaller set by at least 2.0 points.

- **A → B:** 10.0 vs 10.0, gap 0.0. A is dropped. The 8.9 KB of stack pins,
  command lists, state-machine restatement, and 15 upstream skills did not
  change any score.
- **B → C:** 10.0 vs 10.0, gap 0.0. The root is reduced to the minimal
  instructions plus a pointer to the executable contract and the pinned Effect
  reading prerequisite.

The final root is 393 bytes. It keeps only what the checks cannot decide: where
the executable law lives, the gate, the pinned Effect reading prerequisite, and
three judgment rules (cause, tests, size). The eight domain skills from B were
reduced to the two whose domains the task actually exercised
(`investigate-a-failure`, `test-behaviour`); none was opened in any run.

## Context audit

- **No skill was opened in any run.** All 23 A descriptions were always-on
  text; all 8 B descriptions were always-on text; none was invoked.
- **No repo note was opened.** The only files read were the two seeded source
  files and their two property tests. `AGENTS.md` was never opened as a file; it
  was injected into the system prompt.
- First-request context: **10,078 → 7,944 → 7,122 tokens** for A, B, C. A costs
  **2,956 tokens per request** more than C and **2,134** more than B, for no
  score gain.
- The extra text neither helped nor hurt the task outcome; it only consumed
  context. That is the case the prune rule is designed to catch.

## Scope and caveat

The task is a local bug fix with strong property tests. The eight domain skills
were deleted or kept by the pre-registered domain clause, not by measured body
value: only `test-behaviour` and `investigate-a-failure` match the domains the
task actually exercised. A store, lifecycle, SQL, durability, TLA, or profiling
task should re-run this harness before those playbooks are restored. The
mechanical parts of those domains remain enforced by
`scripts/repo-contract.test.ts` and the code.
