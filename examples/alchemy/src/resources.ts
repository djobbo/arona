import * as Cloudflare from "@alchemy.run/cloudflare";
import { migrationsDir } from "@arona/store-cloudflare/migrations";

export const Database = Cloudflare.D1.Database("Sessions", {
  migrations: migrationsDir,
});

export const Cache = Cloudflare.KV.Namespace("SessionCache");
