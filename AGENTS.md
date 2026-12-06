# Arona

Arona is an Effect UI host for Discord and Slack. Mechanical rules live in
`scripts/repo-contract.test.ts`; this file holds what a check cannot.

- Run `vpr check && vpr test && vpr build` before claiming a change is ready.
- Read `node_modules/effect/AGENTS.md` before changing Effect code.
- Fix causes, not symptoms. Do not edit tests to make them pass. Keep the change
  minimal.
