import { TelemetryMetrics, count, withSpan, TelemetrySpans } from "@arona/core";
import { Effect, Schema } from "effect";
import { ApplicationCommandOptionType } from "../../model";
import { DiscordRest } from "../../rest";
import { SlashCommandBuilder } from "../command-builder";

export interface ReloadCommandsOptions {
  readonly clientId: string;
  readonly devGuildId?: string | undefined;
  /** Resolved guild name, used for logs and span attributes when available. */
  readonly guildName?: string | undefined;
  readonly commands: ReadonlyArray<CommandDefinition>;
}

/** A registered command, with either a builder or pre-built JSON. */
export type CommandDefinition =
  | SlashCommandBuilder<any>
  | { readonly command: SlashCommandBuilder<any> }
  | { readonly name: string; readonly json?: unknown };

interface CommandOptionJson {
  readonly name: string;
  readonly type: number;
  readonly required?: boolean;
  readonly options?: ReadonlyArray<CommandOptionJson>;
}

interface CommandJson {
  readonly name: string;
  readonly options?: ReadonlyArray<CommandOptionJson>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isCommandJson = (value: unknown): value is CommandJson =>
  isRecord(value) &&
  typeof value["name"] === "string" &&
  (value["options"] === undefined || Array.isArray(value["options"]));

const jsonOf = (command: CommandDefinition): unknown => {
  if (command instanceof SlashCommandBuilder) return command.toJSON();
  if ("command" in command) return command.command.toJSON();
  return command.json;
};

/** The REST route application commands are registered on. */
export const commandRoute = ({
  clientId,
  devGuildId,
}: Pick<ReloadCommandsOptions, "clientId" | "devGuildId">): `/${string}` =>
  devGuildId
    ? `/applications/${clientId}/guilds/${devGuildId}/commands`
    : `/applications/${clientId}/commands`;

/** The JSON bodies sent to Discord for the registered commands. */
export const commandBodies = (commands: ReadonlyArray<CommandDefinition>): unknown[] =>
  commands.map(jsonOf);

class CommandSummaryError extends Schema.TaggedError<
  CommandSummaryError,
  { readonly brand: unique symbol }
>()("CommandSummaryError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const optionTypeName = (type: number): string => {
  switch (type) {
    case ApplicationCommandOptionType.Subcommand:
      return "subcommand";
    case ApplicationCommandOptionType.SubcommandGroup:
      return "group";
    case ApplicationCommandOptionType.String:
      return "string";
    case ApplicationCommandOptionType.Integer:
      return "integer";
    case ApplicationCommandOptionType.Boolean:
      return "boolean";
    case ApplicationCommandOptionType.User:
      return "user";
    case ApplicationCommandOptionType.Channel:
      return "channel";
    case ApplicationCommandOptionType.Role:
      return "role";
    case ApplicationCommandOptionType.Mentionable:
      return "mentionable";
    case ApplicationCommandOptionType.Number:
      return "number";
    case ApplicationCommandOptionType.Attachment:
      return "attachment";
    default:
      return String(type);
  }
};

const formatOption = (option: CommandOptionJson): string => {
  const required = option.required === true ? "!" : "";
  const nested =
    option.options && option.options.length > 0
      ? `(${option.options.map(formatOption).join(", ")})`
      : "";
  return `${option.name}:${optionTypeName(option.type)}${required}${nested}`;
};

/**
 * A low-cardinality description of each command and its arguments, for logs
 * and telemetry attributes such as `rick-and-morty(query:string!)`.
 */
export const commandSummaries = (
  commands: ReadonlyArray<CommandDefinition>,
): ReadonlyArray<string> =>
  commands.map((command) => {
    const body = jsonOf(command);
    if (!isCommandJson(body)) {
      throw new Error("A command definition has no registration JSON");
    }
    const options = body.options ?? [];
    const args = options.length > 0 ? `(${options.map(formatOption).join(", ")})` : "";
    return `${body.name}${args}`;
  });

/** Resolves the development guild name without requiring a gateway session. */
export const fetchGuildName = ({
  devGuildId,
}: {
  readonly devGuildId?: string | undefined;
}): Effect.Effect<string | undefined, never, DiscordRest> =>
  Effect.gen(function* () {
    if (devGuildId === undefined) return undefined;
    const rest = yield* DiscordRest;
    return yield* rest.getGuild(devGuildId).pipe(
      Effect.map((guild) => (typeof guild.name === "string" ? guild.name : undefined)),
      Effect.catchCause(() => Effect.undefined),
    );
  });

/** Replaces the application's command list with the provided commands. */
export const reloadCommands = (
  options: ReloadCommandsOptions,
): Effect.Effect<void, never, DiscordRest> =>
  Effect.gen(function* () {
    const rest = yield* DiscordRest;
    const resolvedGuildName =
      options.guildName ??
      (yield* fetchGuildName({
        ...(options.devGuildId === undefined ? {} : { devGuildId: options.devGuildId }),
      }));
    const summaries = yield* Effect.try({
      try: () => commandSummaries(options.commands),
      catch: (cause) =>
        new CommandSummaryError({
          message: "A command definition has no registration JSON",
          cause,
        }),
    }).pipe(Effect.orElseSucceed(() => []));
    const target =
      resolvedGuildName === undefined
        ? ""
        : ` in ${resolvedGuildName}${options.devGuildId === undefined ? "" : ` (${options.devGuildId})`}`;
    const attributes = {
      "messaging.system": "discord",
      "arona.commands.count": options.commands.length,
      ...(summaries.length === 0 ? {} : { "arona.commands": summaries.join(", ") }),
      ...(options.devGuildId === undefined ? {} : { "arona.guild.id": options.devGuildId }),
      ...(resolvedGuildName === undefined ? {} : { "arona.guild.name": resolvedGuildName }),
    };

    const details = summaries.length === 0 ? "" : `: ${summaries.join(", ")}`;
    yield* Effect.logInfo(
      `⏳ Started refreshing ${options.commands.length} application (/) command${options.commands.length === 1 ? "" : "s"}${target}${details}.`,
    );

    yield* withSpan(
      Effect.gen(function* () {
        const body = commandBodies(options.commands);
        if (options.devGuildId === undefined) {
          yield* rest.bulkSetApplicationCommands(options.clientId, body);
        } else {
          yield* rest.bulkSetGuildApplicationCommands(options.clientId, options.devGuildId, body);
        }
        yield* count(TelemetryMetrics.commandsReloaded, 1, attributes);
        yield* Effect.logInfo(
          `✅ Successfully reloaded application (/) command${options.commands.length === 1 ? "" : "s"}${target}.`,
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* count(TelemetryMetrics.commandErrors, 1, {
              ...attributes,
              "arona.stage": "reload",
            });
            yield* Effect.logError("Failed to reload application commands", cause);
          }),
        ),
      ),
      TelemetrySpans.commandsReload,
      { attributes },
    );
  });
