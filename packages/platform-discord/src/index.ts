/**
 * Node entry for Discord bots.
 *
 * Worker runtimes import `@arona/platform-discord/worker` instead. This entry
 * adds the gateway client, `MessageTarget`, and the Resvg-backed renderer.
 */
export * from "./public";

export { DiscordGatewayClient, DiscordGatewayEvent } from "./gateway/client";
export { DiscordGatewayClient as GatewayClient } from "./gateway/client";
export type { DiscordGatewayClientOptions, DiscordGatewayClientShape } from "./gateway/client";
export * as Commands from "./commands/reload-commands";
export * as Interactions from "./http";
export * as Render from "./render";
export * as Rest from "./rest";

export { mountMessage, mountMessageScoped, mountSessionMessage, renderMessage } from "./render";
export type { MountMessageOptions, SessionMountOptions } from "./render";
export { nodeWire } from "./wire/node";

export { DiscordHost } from "./host";
export type { DiscordHostOptions, DiscordHostLayerOptions } from "./host";
export { MessageTarget } from "./host/target";
export type { DiscordMessageTarget } from "./host/target";
export type { DiscordMessageRoot } from "./host/root";
