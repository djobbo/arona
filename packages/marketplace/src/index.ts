/**
 * `@arona/marketplace` is Arona's package registry core.
 *
 * Manifests are decoded with Effect `Schema`, versions resolved with the
 * bundled semver implementation, installs planned as dry-run data, and revenue
 * split as integer minor units. Storage and HTTP are interfaces, not vendors:
 * `marketplaceMemoryStoreLayer` and `sqlMarketplaceStoreLayer` implement the
 * store, `handle`/`httpHandler` serve the registry API.
 */
export * from "./semver";
export * from "./errors";
export * from "./manifest";
export * from "./integrity";
export * from "./compatibility";
export * from "./store";
export * from "./store-sql";
export * from "./revenue";
export * from "./registry";
export * from "./json";
export * from "./http";
