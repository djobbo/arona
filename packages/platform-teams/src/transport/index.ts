/**
 * Effect-native Microsoft Teams transport.
 *
 * `TeamsTransport` is the Bot Framework role: create a message activity and
 * replace one in place. `FakeTeamsTransport` is deterministic; the HTTP
 * adapter is a thin `HttpClient` caller with no credential management.
 */
export * from "./errors";
export * from "./types";
export * from "./transport";
export * from "./http";
export * from "./testing";
