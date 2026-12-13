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

Run the bot with `pnpm dev`, then start the DevTools server in a second
terminal to inspect messages, pause at a historical state, and dispatch
messages:

```bash
vpx arona-devtools serve
```

The DevTools viewer is served at `http://127.0.0.1:4774`; set
`ARONA_DEVTOOLS_URL` for the bot when it should connect to a different port.

In development the example installs a console telemetry runtime, so message,
command, and interaction spans are printed to the terminal. Swap
`Telemetry.layer({ console: true })` for an OTLP configuration to send traces
to a collector instead.
