# Ticket triage example

A ticket card with an assignee select, an escalate control, and a resolve/reopen
toggle. One message carries the whole triage state.

```bash
vp install
cp examples/ticket-triage/.env.example examples/ticket-triage/.env
vpr --filter @arona-ex/ticket-triage dev
```

Set `DISCORD_APP_TOKEN` and `DISCORD_APP_ID`. `DISCORD_DEV_GUILD_ID` registers
`/triage` in one server immediately.

## What it shows

- A headless `Select` that owns the selected assignee and sends a typed message.
- A validated assignment: an unknown assignee id is ignored.
- A terminal `resolved` state with an explicit reopen.
- A command that builds a ticket from slash-command options.

The assignee list is local to the example. In a production bot it comes from the
tenant's config or the helpdesk API and arrives through the command layer.
