export * from "./components";
export * from "./constants";
export * from "./http";
export * from "./modal";
export * from "./render-worker";
export * from "./rest";
export * from "./types";
export * from "./vocabulary";
export * from "./wire";
export * from "./wire-json";
export * from "./commands/command-provider";
export * from "./commands/slash-command";
export * from "./command-registration";

import { Context, Layer, Option } from "effect";
import {
  type DiscordClientOptions,
  type DiscordClientShape,
  type RegisteredCommand,
  makeDiscordClient,
} from "./core";
import type { SlashCommandJson } from "./commands/slash-command";
import type { DiscordWire } from "./wire";
import { jsonWire } from "./wire-json";

/** Registration JSON for the Worker profile. */
export type WorkerCommandJson = SlashCommandJson;

/** A command registered with a Worker client. */
export type WorkerCommand = RegisteredCommand<SlashCommandJson>;

export interface DiscordWorkerClientOptions extends DiscordClientOptions {
  readonly wire?: DiscordWire | undefined;
}

export { makeDiscordClient, type DiscordClientOptions, type DiscordClientShape } from "./core";

/**
 * The Worker/HTTP interactions client service.
 *
 * It shares command, session, root and rendering behavior with the gateway
 * client; only the inbound transport and default wire differ.
 */
export class DiscordWorkerClient extends Context.Service<DiscordWorkerClient, DiscordClientShape>()(
  "@arona/discord/DiscordWorkerClient",
) {
  static readonly layer = (
    options: DiscordWorkerClientOptions = { build: Option.none() },
  ): Layer.Layer<DiscordWorkerClient> =>
    Layer.sync(DiscordWorkerClient, () =>
      makeDiscordClient({ ...options, wire: options.wire ?? jsonWire }),
    );
}
