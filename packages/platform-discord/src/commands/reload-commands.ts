import { TelemetryMetrics, count, withSpan, TelemetrySpans } from "@arona/core";
import { Effect, Option, Schema } from "effect";
import { ApplicationCommandOptionType } from "../model";
import { DiscordApplication } from "../client/core";
import { DiscordRest, DiscordRestError, type DiscordRestShape } from "../rest";

export interface ReloadCommandsOptions {
  /** Defaults to `DiscordApplication.clientId`. */
  readonly clientId?: string | undefined;
  /** Defaults to `DiscordApplication.devGuildId`; `None` registers globally. */
  readonly devGuildId?: Option.Option<string> | undefined;
  /** Resolved guild name, used for logs and span attributes when available. */
  readonly guildName?: string | undefined;
  readonly commands: ReadonlyArray<CommandDefinition>;
}

/** A registered command and its pre-built registration JSON. */
export type CommandDefinition = {
  readonly name: string;
  readonly json?: unknown;
};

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

const jsonOf = (command: CommandDefinition): unknown => command.json;

/** The REST route application commands are registered on. */
export const commandRoute = ({
  clientId,
  devGuildId,
}: Pick<ReloadCommandsOptions, "clientId" | "devGuildId">): `/${string}` => {
  const guildId = Option.getOrUndefined(devGuildId ?? Option.none());
  return guildId
    ? `/applications/${clientId}/guilds/${guildId}/commands`
    : `/applications/${clientId}/commands`;
};

/**
 * The JSON bodies sent to Discord for the registered commands.
 *
 * A command without registration JSON is skipped rather than sent as `null`;
 * `reloadCommands` reports the count so a broken command is visible instead of
 * silently replacing the list with an invalid entry.
 */
export const commandBodies = (commands: ReadonlyArray<CommandDefinition>): unknown[] =>
  commands.flatMap((command) => {
    const json = jsonOf(command);
    return json === undefined || json === null ? [] : [json];
  });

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
  rest,
}: {
  readonly devGuildId: Option.Option<string>;
  readonly rest: DiscordRestShape;
}): Effect.Effect<string | undefined, never> =>
  Effect.gen(function* () {
    const guildId = Option.getOrUndefined(devGuildId);
    if (guildId === undefined) return undefined;
    return yield* rest.getGuild(guildId).pipe(
      Effect.map((guild) => (typeof guild.name === "string" ? guild.name : undefined)),
      Effect.catchCause(() => Effect.undefined),
    );
  });

const optionalEntry = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });

const commandTarget = (
  guildName: string | undefined,
  devGuildId: Option.Option<string> | undefined,
): string => {
  if (guildName === undefined) return "";
  const guildId = Option.getOrUndefined(devGuildId ?? Option.none());
  const suffix = guildId === undefined ? "" : ` (${guildId})`;
  return ` in ${guildName}${suffix}`;
};

const commandAttributes = (
  options: ReloadCommandsOptions,
  devGuildId: string | undefined,
  summaries: ReadonlyArray<string>,
  guildName: string | undefined,
): Readonly<Record<string, unknown>> => ({
  "messaging.system": "discord",
  "arona.commands.count": options.commands.length,
  ...optionalEntry("arona.commands", summaries.length === 0 ? undefined : summaries.join(", ")),
  ...optionalEntry("arona.guild.id", devGuildId),
  ...optionalEntry("arona.guild.name", guildName),
});

const plural = (count: number): string => (count === 1 ? "" : "s");

const summaryDetails = (summaries: ReadonlyArray<string>): string =>
  summaries.length === 0 ? "" : `: ${summaries.join(", ")}`;

/** Replaces the application's command list with the provided commands. */
export const reloadCommands = (
  options: ReloadCommandsOptions,
): Effect.Effect<void, DiscordRestError, DiscordRest> =>
  Effect.gen(function* () {
    const rest = yield* DiscordRest;
    const application = yield* DiscordApplication;
    const clientId = options.clientId ?? application.clientId;
    if (clientId === undefined) {
      return yield* new DiscordRestError({
        operation: "reloadCommands",
        message: "reloadCommands requires clientId or DiscordApplication.clientId",
        cause: new Error("Missing Discord application id"),
      });
    }
    const devGuildIdOption = options.devGuildId ?? application.devGuildId ?? Option.none<string>();
    const devGuildId = Option.getOrUndefined(devGuildIdOption);
    const resolvedGuildName =
      options.guildName ?? (yield* fetchGuildName({ devGuildId: devGuildIdOption, rest }));
    const summaries = yield* Effect.try({
      try: () => commandSummaries(options.commands),
      catch: (cause) =>
        new CommandSummaryError({
          message: "A command definition has no registration JSON",
          cause,
        }),
    }).pipe(Effect.orElseSucceed(() => []));
    const target = commandTarget(resolvedGuildName, devGuildIdOption);
    const attributes = commandAttributes(options, devGuildId, summaries, resolvedGuildName);
    const details = summaryDetails(summaries);
    const countText = `${options.commands.length} application (/) command${plural(options.commands.length)}`;

    yield* Effect.logInfo(`⏳ Started refreshing ${countText}${target}${details}.`);

    const bodies = commandBodies(options.commands);
    const missing = options.commands.length - bodies.length;
    if (missing > 0) {
      yield* Effect.logWarning(
        `Skipping ${missing} command${plural(missing)} without registration JSON; Discord would reject the whole list`,
      );
    }

    yield* withSpan(
      Effect.gen(function* () {
        if (bodies.length === 0 && options.commands.length > 0) {
          yield* Effect.logError(
            "No application command has registration JSON; leaving the existing Discord command list unchanged",
          );
          return;
        }
        if (devGuildId === undefined) {
          yield* rest.bulkSetApplicationCommands(clientId, bodies);
        } else {
          yield* rest.bulkSetGuildApplicationCommands(clientId, devGuildId, bodies);
        }
        yield* count(TelemetryMetrics.commandsReloaded, 1, attributes);
        yield* Effect.logInfo(`✅ Successfully reloaded ${countText}${target}.`);
      }),
      TelemetrySpans.commandsReload,
      { attributes },
    ).pipe(
      Effect.tapError(() =>
        count(TelemetryMetrics.commandErrors, 1, {
          ...attributes,
          "arona.stage": "reload",
        }),
      ),
      Effect.tapCause((cause) => Effect.logError("Failed to reload application commands", cause)),
    );
  });
