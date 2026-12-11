/// <reference types="node" />
import { fileURLToPath } from "node:url";

/** Absolute path to the PostgreSQL migrations shipped with this package. */
export const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url).href);
