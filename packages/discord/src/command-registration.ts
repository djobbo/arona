import { credentials, Services } from "@distilled.cloud/discord";
import { Layer, ManagedRuntime, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type { WorkerCommandJson } from "./worker";

export interface RegisterWorkerCommandsOptions {
  readonly applicationId: string;
  readonly token: string;
  /** Register in one guild instead of globally. */
  readonly guildId?: string | undefined;
  readonly commands: ReadonlyArray<WorkerCommandJson>;
  /** Defaults to Discord's v10 API. */
  readonly apiBase?: string | undefined;
}

/**
 * Replaces the application's command list with plain JSON command descriptors.
 *
 * This uses Distilled's bulk-set operation, so it works from a Worker, a
 * script, or a deploy hook without discord.js.
 */
export const registerWorkerCommands = async (
  options: RegisterWorkerCommandsOptions,
): Promise<void> => {
  const layer = Layer.mergeAll(
    FetchHttpClient.layer,
    credentials({
      token: Redacted.make(options.token),
      tokenType: "Bot",
      ...(options.apiBase === undefined ? {} : { apiBaseUrl: options.apiBase }),
    }),
  );
  const runtime = ManagedRuntime.make(layer);
  try {
    const body = options.commands as never;
    if (options.guildId === undefined) {
      await runtime.runPromise(
        Services.discord.bulkSetApplicationCommands({
          application_id: options.applicationId,
          body,
        }),
      );
    } else {
      await runtime.runPromise(
        Services.discord.bulkSetGuildApplicationCommands({
          application_id: options.applicationId,
          guild_id: options.guildId,
          body,
        }),
      );
    }
  } finally {
    await runtime.dispose();
  }
};
