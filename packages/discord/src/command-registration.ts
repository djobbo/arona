import { Effect, Option } from "effect";
import { type DiscordRestError, DiscordRest } from "./rest";
import type { SlashCommandJson } from "./commands/slash-command";

export interface RegisterWorkerCommandsOptions {
  readonly applicationId: string;
  /** Register in one guild instead of globally. Pass `Config.option(...)` directly. */
  readonly guildId: Option.Option<string>;
  readonly commands: ReadonlyArray<SlashCommandJson>;
}

/**
 * Replaces the application's command list with plain JSON command descriptors.
 *
 * This uses dfx's bulk-set operations, so it works from a Worker, a script,
 * or a deploy hook without a gateway client.
 */
export const registerWorkerCommands = (
  options: RegisterWorkerCommandsOptions,
): Effect.Effect<void, DiscordRestError, DiscordRest> =>
  Effect.gen(function* () {
    const rest = yield* DiscordRest;
    const body = [...options.commands];
    const guildId = Option.getOrUndefined(options.guildId);
    if (guildId === undefined) {
      yield* rest.bulkSetApplicationCommands(options.applicationId, body).pipe(Effect.asVoid);
    } else {
      yield* rest
        .bulkSetGuildApplicationCommands(options.applicationId, guildId, body)
        .pipe(Effect.asVoid);
    }
  });
