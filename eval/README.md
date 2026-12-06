# Agent-text ablation

Pre-registration: `PREREGISTRATION.md`. Task: `TASK.md`.

## Reproduce

```sh
vpx eval/eval.ts setup     # three condition copies under /tmp/arona-eval
vpx eval/eval.ts run       # 9 runs, fixed order
vpx eval/eval.ts prepare   # blind the diffs and automated scores
vpx eval/eval.ts judge     # separate judge model
vpx eval/eval.ts combine   # scorecard.md
```

The harness is TypeScript + Effect (`eval/eval.ts`); it uses `FileSystem`,
`Path`, `Config`, `Console`, and `ChildProcess`, not Node builtins or shell
scripts.

Environment overrides: `EVAL_ROOT`, `MODEL` (worker), `JUDGE_MODEL`,
`TIMEOUT_SECONDS`.

Each run starts from `git reset --hard <condition>-base` in its own condition
copy, so the code is identical and only `AGENTS.md`, `.agents/skills`, and
`docs/notes` differ. The traits MCP and the ratstack MCP are disabled in every
condition (`opencode.json` is `{}`) so the comparison is repo text only.

Automated probes: core tests, core type check, core lint, the repo contract,
changed files/lines, and test-file edits. The agent-text budget block in the
contract is skipped under `ARONA_EVAL=1`.

The transcript inspector records the first request's input tokens, every tool
call, opened paths, and skill loads. `scorecard.md` lists files and skills that
were actually opened.
