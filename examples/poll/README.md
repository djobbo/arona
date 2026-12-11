# Poll example

A live single-choice poll. Each reader gets one vote; the message edits in place
with counts and percentages, and a close control freezes the result.

```bash
vp install
cp examples/poll/.env.example examples/poll/.env
vpr --filter @arona-ex/poll dev
```

Set `DISCORD_APP_TOKEN` and `DISCORD_APP_ID`. `DISCORD_DEV_GUILD_ID` registers
`/poll` in one server immediately.

## What it shows

- An array in the model (`ballots`) folded into counts in the view.
- A duplicate vote from the same actor is ignored, not counted twice.
- A closed poll rejects further votes.
- Slash-command options parsed into a dynamic set of buttons.

The voter id comes from the interaction (`interaction.user?.id`), so the model
stays a plain serialisable value and the same component can resume from a store.
