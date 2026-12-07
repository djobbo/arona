# Agent-text audit

Scope: root instructions, skills, traits, repo notes, and contributor docs. The
generated `docs/src/content/docs/reference/` tree is TypeDoc output, not
agent-facing prose, and is excluded.

## 1. Inventory and classification

Classification of every claim in the pre-audit text:

- **Restates code/types** — the tree already says it; delete.
- **Mechanically enforceable** — moved to a check, then deleted.
- **Irreducible judgment** — kept only where a check cannot decide it.

### Root instructions (`AGENTS.md`, 4,865 bytes before, 393 after)

| Claim                                                                              | Class                           | Destination                               |
| ---------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------- |
| Project identity                                                                   | judgment                        | kept, one line                            |
| pnpm/Node versions, `devEngines`, no `packageManager`                              | enforceable                     | `toolchain contract`                      |
| vite-plus only; no Turbo/tsrs/Lefthook                                             | enforceable                     | forbidden-dependency + script + CI checks |
| Effect / platform-node / UI-devtools pins and patches                              | enforceable                     | release/patch contract                    |
| XState and `@xstate/effect` pins                                                   | enforceable                     | release contract                          |
| `@typeonce/effect-machine` retired                                                 | enforceable                     | forbidden-dependency check                |
| Command list                                                                       | restates `package.json`         | deleted; gate line kept                   |
| Gate command                                                                       | judgment/operational            | kept, one line                            |
| `createMachine` / `deriveMachineTable` / `createEffectActor` / `createEffectLogic` | restates code + on-demand skill | deleted from root; skill + contract check |
| Behaviour test beside every lifecycle                                              | enforceable                     | contract check                            |
| Interrupt `connecting`; no `Deferred` handoff                                      | restates code + login test      | deleted                                   |
| Read `node_modules/effect/AGENTS.md`                                               | judgment                        | kept, one line                            |
| Typed errors, cause, repair at the knowing boundary                                | judgment                        | kept, one line                            |
| One timeout, same-key retries, nothing held across a call                          | judgment                        | kept, one line; `durability` skill        |
| `any`/`unknown` error channels fail                                                | enforceable                     | lint (existing)                           |
| Unstable APIs warn, nameable channels error                                        | enforceable                     | config contract                           |
| Property/model tests, no tautology/change-detector                                 | judgment                        | kept, one line; `test-behaviour` skill    |
| No regression test when a behaviour gap exists                                     | judgment                        | folded into the same line                 |
| Actor tests use `Effect.scoped` and real `send`/`waitFor`                          | restates the tests + skill      | deleted                                   |
| Core/platform/store boundaries                                                     | enforceable                     | boundary contract                         |
| Alchemy owns the Worker recipe                                                     | enforceable                     | alchemy-import contract                   |
| Store lease protocol stays in sync with TLA+                                       | judgment                        | kept, one line; `model-a-protocol` skill  |
| Ratstack is a reference                                                            | judgment                        | kept, one line                            |
| Never `--no-verify`                                                                | generic norm, CI already gates  | deleted                                   |
| Never loosen config                                                                | enforceable                     | strictness contract                       |
| Never commit `dist`/secrets/`.agent_sources`                                       | enforceable                     | hygiene contract + `.gitignore`           |

### Traits (14 files, 7,261 bytes retained after pruning)

| Trait                                       | Class       | Destination                                                    |
| ------------------------------------------- | ----------- | -------------------------------------------------------------- |
| `effect-native-apis-only`                   | enforceable | source-policy check; boundary directives                       |
| `no-manual-tag-discrimination`              | enforceable | source-policy check; code moved to `Data.TaggedEnum` + `Match` |
| `no-type-escape-hatches`                    | enforceable | source-policy check; 3 `as never` removed                      |
| `pin-github-action-versions`                | enforceable | workflow contract                                              |
| `runtime-deps-in-dependencies`              | enforceable | runtime-import contract                                        |
| `vite-plus-toolchain`                       | enforceable | script + CI contract                                           |
| `xstate-for-state-machines`                 | enforceable | lifecycle contract + skill                                     |
| Assertion permits and repair path (5 files) | judgment    | kept                                                           |
| `prefer-effect-native-infrastructure`       | judgment    | kept                                                           |
| `lead-arona-docs-with-arona-value`          | judgment    | kept                                                           |

### Repo notes (`docs/notes/`, 60 KB before, 8.5 KB after)

| Note                   | Class                                     | Decision                                             |
| ---------------------- | ----------------------------------------- | ---------------------------------------------------- |
| `LINTING.md`           | restates config and scripts               | deleted; config contract                             |
| `LAYER-CONVENTIONS.md` | restates exported layers/Naming           | deleted; code is the source                          |
| `STATE-MACHINES.md`    | restates machines and tests               | deleted; code + tests + skill                        |
| `INVARIANTS.md`        | maps invariant IDs to tests               | deleted; tests are executable, README points at them |
| `BUG-REGRESSIONS.md`   | historical traceability                   | deleted; git history + tests                         |
| `PERFORMANCE.md`       | measured evidence, not a rule             | kept                                                 |
| `LOCAL-EFFECT.md`      | procedural runbook for patch regeneration | kept                                                 |
| `specs/README.md`      | bounded-model proof and bounds            | kept                                                 |

### Skills (23 files/98 Markdown files, 868 KB before; 2 files after)

Deleted because they target the upstream ratstack repo, not Arona: no Arona
path, no Arona package, or a domain Arona does not have (email-list migration,
feature flags, Railway shipping, Foldkit, ratstack prompts, capability
projections, peer catalogs, package pruning, meta-routing, learning mode,
generic security encyclopedia, wiki pages).

`add-a-capability`, `add-a-feature-flag`, `find-peers`, `gardener`,
`keep-or-cut`, `learn`, `learn-alchemy`, `learn-rat-stack`, `onboard-a-list`,
`rat-stack-mode`, `security-audit`, `ship`, `uncomplect`, `use-a-prompt`,
`write-a-wiki-page`.

The first prune kept eight Arona-specific skills. The ablation then opened none
of them across nine runs, so the pre-registered rule kept only the two whose
domain the task exercised: `investigate-a-failure` and `test-behaviour`. The
other six (`add-a-lifecycle-machine`, `add-a-store`, `durability`,
`query-design`, `model-a-protocol`, `profile-a-worker`) were deleted; the
mechanical parts they described live in the contract test and the code, and
they can be restored when a task actually enters those domains.

The pre-audit skills contained 47 files that referenced `rat-stack`, `Foldkit`,
or `@rat-stack`, and 58 references to paths that do not exist in this repo. The
contract test now rejects both.

## 2. Enforcement added

`scripts/repo-contract.test.ts` is part of `vpr test` and runs in the existing
Code QA matrix. It checks:

1. one pinned toolchain, no forbidden runner, no raw pnpm/npm in scripts;
2. CI uses `setup-vp` and pins every action to an exact tag or SHA;
3. Effect, platform-node, and UI-devtools stay on one release, and both patches
   are registered against that release;
4. the strict lint/type preset and the two deliberate exceptions are unchanged;
5. core imports no platform/store/provider code; Alchemy stays in the recipe
   package; every runtime import is declared in `dependencies`;
6. no escape-hatch assertion, hand-written `_tag`, `async`/`await`/`Promise`, or
   bypassed actor in production source (file-level `traits-ignore-file` is the
   only exception, with a reason);
7. every lifecycle machine has a behaviour test beside it;
8. no tracked `dist`, `.env`, `.agent_sources`, or local trait store;
9. `AGENTS.md` stays under 2.6 KB, skills stay relevant and reachable, and local
   links resolve;
10. repo scripts are TypeScript + Effect: no `.js`/`.mjs`/`.sh`/`.py`/`.rb`
    scripts, no `node:` imports, no `process`/`console`, and no async/Promise.
    Published `bin` files stay as thin Effect shims over built TypeScript.

## 3. What changed in code because a rule became executable

- `packages/platform-discord/src/gateway/message.ts`: removed three `as never`
  assertions by typing the payload as `DiscordPayload`.
- `packages/platform-discord/src/gateway/login.ts` and `client.ts`: replaced a
  hand-written `_tag` union and two `._tag` branches with `Data.TaggedEnum` and
  `Match`.
- Boundary adapters that must accept a Promise (WebCrypto, Slack Bolt,
  Cloudflare D1/KV, Vite hooks, the Node HTTP example) now carry a one-line
  `traits-ignore-file` directive with a reason instead of leaving the rule
  unenforced or pretending the boundary is Effect-native.

## 4. Text left in place

Only rules that a check cannot decide: identity, the gate command, the Effect
reading prerequisite, typed-error repair, durability judgment, test quality,
cross-package ownership, and the ratstack reference. Everything else is a
check, a type, or a test.

## 5. Ablation result

See `eval/RESULTS.md`. All three conditions scored 10/10 on three replicates.
The pre-registered rule therefore dropped A and then B: the final root is 393
bytes. No skill was opened in any run, and the only files read were the two
seeded sources and their two property tests. A cost 2,956 more first-request
tokens than C for no score gain.
