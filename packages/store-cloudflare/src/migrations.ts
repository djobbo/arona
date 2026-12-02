import { fileURLToPath } from "node:url";

/** Absolute path to the D1 SQL migrations shipped with this package. */
export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url).href);
