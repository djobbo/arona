---
name: typescript-effect-scripts
subject: Repository-owned scripts and command-line entry points.
requirement: Write scripts in TypeScript and compose them with Effect. Use
  Effect-native modules such as FileSystem, Path, Config, Console, ChildProcess,
  Schema, and the effect/cli Command/Prompt APIs instead of Node builtin
  modules, `process`, or `console`. Published `bin` files may be thin JavaScript
  shims that import a built TypeScript Effect entry point.
applicability: Applies to scripts, eval harnesses, specs runners, package
  scripts, and CLI entry points. Does not apply to generated build output,
  third-party tool configuration files, or test harnesses.
purpose: Keeps repository scripts typed, testable, and consistent with the
  Effect runtime, and prevents untested shell or JavaScript glue.
---
Reference implementations: `eval/eval.ts`, `specs/check.ts`, and `packages/create-arona-app/scripts/copy-templates.ts`. `scripts/repo-contract.test.ts` enforces the rule for repo scripts.