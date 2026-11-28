import { d1SessionStore } from "@arona/cloudflare";
import { createInteractionsHandler, DiscordWorkerClient } from "@arona/discord/worker";
import type { ApiEnv } from "../alchemy.run.ts";
import { counter } from "./counter.ts";

export default {
  async fetch(request: Request, env: ApiEnv, _ctx: ExecutionContext) {
    const client = new DiscordWorkerClient({
      sessions: d1SessionStore(env.DB),
      build: env.BUILD_ID,
    }).addCommands([counter]);

    return createInteractionsHandler({
      client,
      publicKey: env.DISCORD_PUBLIC_KEY,
      token: env.DISCORD_APP_TOKEN,
      // Inline mode supports modals. For slow work:
      // defer: true,
      // background: (work) => ctx.waitUntil(work),
    })(request);
  },
};
