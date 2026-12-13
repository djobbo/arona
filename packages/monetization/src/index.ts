/**
 * `@arona/monetization` is the schema-first monetization toolkit for Arona
 * bots: plans, SKUs, entitlements, trials, grants, provider adapters, and
 * Discord/Slack paywalls.
 *
 * Core Arona features stay free. Gate optional capacity and extras, never the
 * host, routing, sessions, or transport.
 */
export * from "./schema";
export * from "./errors";
export * from "./store";
export * from "./store-memory";
export * from "./store-sql";
export * from "./entitlement";
export * from "./billing";
export * from "./provider-fake";
export * from "./provider-external";
export * from "./provider-discord";
export * from "./guard";
export * from "./ui";
export * from "./ui-discord";
export * from "./ui-slack";
