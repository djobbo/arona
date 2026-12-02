# Counter

The smallest working Arona bot: a `/counter` slash command and one button that
increments a count. Pass the optional integer `start_count` to begin anywhere.

```bash
pnpm install
pnpm build
cp examples/counter/.env.example examples/counter/.env
pnpm --filter @arona-ex/counter dev
```

Set `DISCORD_APP_TOKEN` and `DISCORD_APP_ID` in `.env`. `DISCORD_DEV_GUILD_ID`
is optional; when set, commands register instantly in that guild.
