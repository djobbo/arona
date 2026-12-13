# Arona

Arona is an Effect UI host for Discord, Slack, and Microsoft Teams, with
Telegram and Google Chat in preview. Mechanical rules live in
`scripts/repo-contract.test.ts`; this file holds what a check cannot.

- Run `vpr check && vpr test && vpr build` before claiming a change is ready.
- Read `node_modules/effect/AGENTS.md` before changing Effect code.
- Read `.agents/traits` before changing code; when the Traits MCP is connected,
  review with `check_traits` and propose new preferences with `derive_trait`.
- Fix causes, not symptoms. Do not edit tests to make them pass. Keep the change
  minimal.
