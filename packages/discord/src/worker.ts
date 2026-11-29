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
export * from "./commands/slash-command-api";
export * from "./command-registration";

import type { MessageSessionStoreShape } from "@arona/core";
import { Effect } from "effect";
import { DiscordClientCore, type RegisteredCommand } from "./core";
import type { SlashCommandJson } from "./commands/slash-command";
import type { DiscordWire } from "./wire";
import { jsonWire } from "./wire-json";

/** Registration JSON for the Worker profile. */
export type WorkerCommandJson = SlashCommandJson;

/** A command registered with a Worker client. */
export type WorkerCommand = RegisteredCommand<SlashCommandJson>;

export interface DiscordWorkerClientOptions {
  readonly sessions?: MessageSessionStoreShape | undefined;
  readonly build?: string | undefined;
  readonly wire?: DiscordWire | undefined;
  /** Commands installed when the client is created. */
  readonly commands?: ReadonlyArray<RegisteredCommand<SlashCommandJson>> | undefined;
}

/**
 * A Worker/HTTP interactions runtime.
 *
 * It shares the command, session, root and rendering core with the gateway
 * client; only the inbound transport differs.
 */
export class DiscordWorkerClient extends DiscordClientCore {
  /** Creates a client from an Effect program. */
  static make(options: DiscordWorkerClientOptions = {}): Effect.Effect<DiscordWorkerClient> {
    return Effect.sync(() => new DiscordWorkerClient(options));
  }

  constructor(options: DiscordWorkerClientOptions = {}) {
    super({ ...options, wire: options.wire ?? jsonWire });
  }
}
