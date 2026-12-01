# Arona example

`src/commands/search.ts` is the `/search` slash command. `src/components/search/`
is the message: `index.ts` owns the model and update, and the other files are
the character card, picker, pagination, and search form. `src/queries/characters.ts`
loads pages from the Rick and Morty API. `src/index.ts` starts the gateway client.

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Set `DISCORD_APP_TOKEN`, `DISCORD_APP_ID`, and optionally `DISCORD_DEV_GUILD_ID` in `.env`.

Sessions are stored in `.arona/sessions.sqlite` (`ARONA_SQLITE_PATH` overrides the path). A restart resumes the search message from that file.

`pnpm dev` watches the sources, rebuilds the bot, and restarts it. `pnpm build` writes a production bundle to `dist/index.js`.

Run the bot with the DevTools server to inspect messages, pause at a historical
state, and dispatch messages:

```bash
pnpm devtools
```

`pnpm devtools` sets `ARONA_DEVTOOLS_URL` for the bot and serves the web
inspector at `http://127.0.0.1:4774`. In another terminal, start the terminal
viewer:

```bash
pnpm exec arona-devtools tui
```

In development the example installs a console telemetry runtime, so message,
command, and interaction spans are printed to the terminal. Swap
`Telemetry.layer({ console: true })` for an OTLP configuration to send traces
to a collector instead.
