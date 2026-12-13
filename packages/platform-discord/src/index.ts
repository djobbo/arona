/**
 * Node entry for Discord bots.
 *
 * Worker runtimes import `@arona/platform-discord/worker` instead. This entry
 * adds the gateway client, `MessageTarget`, and the Resvg-backed renderer.
 */
export * from "./public";

export { bot } from "./bot";
export type { DiscordBot, DiscordBotConfig, DiscordBotManifest, DiscordBotOptions } from "./bot";
export { gateway, http, transport } from "./transports";
export type { GatewayTransport, HttpTransport, Transport } from "./transports";
export { layer, layerGateway, layerHttp, program } from "./high-level";
export type {
  DiscordGatewayServices,
  DiscordProgramOptions,
  DiscordSharedServices,
  DiscordWorkerServices,
} from "./high-level";
export { runtime } from "./runtime";

export { DiscordGatewayClient, DiscordGatewayEvent } from "./gateway/client";
export { AronaClient } from "./client/facade";
export type { AronaClientShape } from "./client/facade";
export type { DiscordGatewayClientOptions, DiscordGatewayClientShape } from "./gateway/client";
export * as Commands from "./commands/reload-commands";
export * as Render from "./render";
export * as Rest from "./rest";

export { mountMessage, mountMessageScoped, mountSessionMessage, renderMessage } from "./render";
export type { MountMessageOptions, SessionMountOptions } from "./render";
export { nodeWire } from "./wire/node";

export { DiscordHost } from "./host";
export type { DiscordHostOptions, DiscordHostLayerOptions } from "./host";
export { MessageTarget, makeDiscordMessageTarget } from "./host/target";
export type { DiscordMessageTarget } from "./host/target";
export type { DiscordMessageRoot } from "./host/root";
