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

const optionTypeNames: Readonly<Record<number, string>> = {
  [ApplicationCommandOptionType.Subcommand]: "subcommand",
  [ApplicationCommandOptionType.SubcommandGroup]: "group",
  [ApplicationCommandOptionType.String]: "string",
  [ApplicationCommandOptionType.Integer]: "integer",
  [ApplicationCommandOptionType.Boolean]: "boolean",
  [ApplicationCommandOptionType.User]: "user",
  [ApplicationCommandOptionType.Channel]: "channel",
  [ApplicationCommandOptionType.Role]: "role",
  [ApplicationCommandOptionType.Mentionable]: "mentionable",
  [ApplicationCommandOptionType.Number]: "number",
  [ApplicationCommandOptionType.Attachment]: "attachment",
};

const optionTypeName = (type: number): string => optionTypeNames[type] ?? String(type);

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

const optionalEntry = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });

const commandTarget = (guildName: string | undefined, devGuildId: string | undefined): string => {
  if (guildName === undefined) return "";
  const suffix = devGuildId === undefined ? "" : ` (${devGuildId})`;
  return ` in ${guildName}${suffix}`;
};

const commandAttributes = (
  options: ReloadCommandsOptions,
  summaries: ReadonlyArray<string>,
  guildName: string | undefined,
): Readonly<Record<string, unknown>> => ({
  "messaging.system": "discord",
  "arona.commands.count": options.commands.length,
  ...optionalEntry("arona.commands", summaries.length === 0 ? undefined : summaries.join(", ")),
  ...optionalEntry("arona.guild.id", options.devGuildId),
  ...optionalEntry("arona.guild.name", guildName),
});

const plural = (count: number): string => (count === 1 ? "" : "s");

const summaryDetails = (summaries: ReadonlyArray<string>): string =>
  summaries.length === 0 ? "" : `: ${summaries.join(", ")}`;

/** Replaces the application's command list with the provided commands. */
export const reloadCommands = (
  options: ReloadCommandsOptions,
): Effect.Effect<void, never, DiscordRest> =>
  Effect.gen(function* () {
    const rest = yield* DiscordRest;
    const resolvedGuildName =
      options.guildName ??
      (yield* fetchGuildName(
        options.devGuildId === undefined ? {} : { devGuildId: options.devGuildId },
      ));
    const summaries = yield* Effect.try({
      try: () => commandSummaries(options.commands),
      catch: (cause) =>
        new CommandSummaryError({
          message: "A command definition has no registration JSON",
          cause,
        }),
    }).pipe(Effect.orElseSucceed(() => []));
    const target = commandTarget(resolvedGuildName, options.devGuildId);
    const attributes = commandAttributes(options, summaries, resolvedGuildName);
    const details = summaryDetails(summaries);
    const countText = `${options.commands.length} application (/) command${plural(options.commands.length)}`;

    yield* Effect.logInfo(`⏳ Started refreshing ${countText}${target}${details}.`);

    yield* withSpan(
      Effect.gen(function* () {
        const body = commandBodies(options.commands);
        if (options.devGuildId === undefined) {
          yield* rest.bulkSetApplicationCommands(options.clientId, body);
        } else {
          yield* rest.bulkSetGuildApplicationCommands(options.clientId, options.devGuildId, body);
        }
        yield* count(TelemetryMetrics.commandsReloaded, 1, attributes);
        yield* Effect.logInfo(`✅ Successfully reloaded ${countText}${target}.`);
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
