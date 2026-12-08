/**
 * The Effect-native Discord transport Arona builds on.
 *
 * The implementation is a thin wrapper around dfx: it owns the REST client,
 * the Gateway connection, signature verification and the Discord wire types.
 * `@arona/platform-discord` adds the Components V2 renderer, commands and
 * message lifecycle on top. Import the full dfx type surface from
 * `@arona/platform-discord/transport/types` when you need it.
 */

export * from "./gateway";
export * from "./rest";
export * from "./signature";
export * from "./transport";
