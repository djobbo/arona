import * as Cloudflare from "@alchemy.run/cloudflare";

export const Database = Cloudflare.D1.Database("Sessions", {
  migrations: new URL("../../../packages/cloudflare/migrations", import.meta.url).pathname,
});

export const Cache = Cloudflare.KV.Namespace("SessionCache");
