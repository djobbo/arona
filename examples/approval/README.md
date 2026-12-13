# Approval example

A slash command that posts an approval request with **Approve**, **Reject**, and
an **Add comment** modal. The decision and comment stay in the component model,
so the message edits in place.

```bash
vp install
cp examples/approval/.env.example examples/approval/.env
vpr --filter @arona-ex/approval dev
```

Set `DISCORD_APP_TOKEN` and `DISCORD_APP_ID`. `DISCORD_DEV_GUILD_ID` registers
`/approval` in one server immediately.

## What it shows

- A typed `Message` with five cases, including a modal submit.
- A decision that is final: buttons disappear once the status leaves `pending`.
- A modal rendered conditionally from the model.
- A command whose props are decoded from slash-command options.

The example logs the decision through the message only. A real app would perform
the side effect after checking the settled status, or emit an event to a
durable workflow.
