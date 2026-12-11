/**
 * `@arona/agent` is the runtime and UI kit for chat-based AI agents.
 *
 * The runtime owns one durable Arona message, folds a Schema event model into a
 * persisted run document, and gates side effects behind typed, idempotent
 * approvals. Platform entry points are subpaths:
 *
 * - `@arona/agent/discord` renders the presentation with Discord components.
 * - `@arona/agent/slack` renders the presentation with Slack Block Kit.
 * - `@arona/agent/testing` supplies an in-memory recording channel.
 */
export * from "./approval";
export * from "./channel";
export * from "./errors";
export * from "./event";
export * from "./presentation";
export * from "./session";
export * from "./state";
