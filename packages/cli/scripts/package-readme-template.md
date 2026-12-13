# @arona/cli

Create, run, preview, diagnose and deploy an [Arona](https://github.com/djobbo/arona)
bot from one command.

```bash
npx @arona/cli create my-bot
cd my-bot
npx @arona/cli dev
```

## Commands

| Command         | What it does                                                                        |
| --------------- | ----------------------------------------------------------------------------------- |
| `arona create`  | Scaffold a new app from a template, then install it.                                |
| `arona dev`     | Start the bot in watch mode, the DevTools server, the viewer, and optional tunnels. |
| `arona preview` | Render one component in the browser with no Discord or Slack token.                 |
| `arona doctor`  | Report env vars, permissions, platform limits and schema drift with a fix for each. |
| `arona deploy`  | Deploy through Alchemy, Wrangler, or the project's deploy script.                   |

## Templates

{{templatesList}}

## Local development

```bash
pnpm install
pnpm build
```

The build copies the workspace examples into `templates/` and rewrites them to
standalone packages. `arona create` reads that directory.
