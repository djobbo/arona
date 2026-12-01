import { Effect, Option } from "effect";
import { DiscordApplication } from "../client/core";
import {
  type DiscordRestError,
  DiscordRest,
  DiscordRestError as DiscordRestFailure,
} from "../rest";
import type { SlashCommandJson } from "./slash-command";

export interface RegisterWorkerCommandsOptions {
  /** Defaults to `DiscordApplication.clientId`. */
  readonly applicationId?: string | undefined;
  /** Defaults to `DiscordApplication.devGuildId`; `None` registers globally. */
  readonly guildId?: Option.Option<string> | undefined;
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
    const application = yield* DiscordApplication;
    const applicationId = options.applicationId ?? application.clientId;
    if (applicationId === undefined) {
      return yield* new DiscordRestFailure({
        operation: "registerWorkerCommands",
        message: "registerWorkerCommands requires applicationId or DiscordApplication.clientId",
        cause: new Error("Missing Discord application id"),
      });
    }
    const body = [...options.commands];
    const guildId = Option.getOrUndefined(
      options.guildId ?? application.devGuildId ?? Option.none(),
    );
    if (guildId === undefined) {
      yield* rest.bulkSetApplicationCommands(applicationId, body).pipe(Effect.asVoid);
    } else {
      yield* rest.bulkSetGuildApplicationCommands(applicationId, guildId, body).pipe(Effect.asVoid);
    }
  });
