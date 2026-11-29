import type { Component } from "@effect/ui";
import type { Layer } from "effect";
import { Effect, Schema } from "effect";
import { mountMessageWith, mountSessionMessageWith } from "../session-render";
import type { CommandClient, RegisteredCommand } from "../core";
import type { DiscordInteraction } from "../model";
import * as Discord from "../vocabulary";
import { CommandProvider } from "./command-provider";
import type { SlashCommandContract, SlashCommandJson } from "./slash-command";

/** What a slash command implementation mounts. */
export type SlashCommandComponent = Component.Any;

/** The implementation half of a slash command. */
export interface ImplementSlashCommandOptions<ComponentType extends Component.Any = Component.Any> {
  /** The component rendered when the command runs. Its props are the contract params. */
  readonly component: ComponentType;
  /** Layers the component needs, such as Query or Command services. */
  readonly layer?: Layer.Layer<any, any, any> | undefined;
}

/** The parts of an implementation that are checked separately from the contract. */
export interface BindSlashCommandOptions {
  readonly component: Component.Any;
  readonly layer?: Layer.Layer<any, any, any> | undefined;
}

/** A slash command implementation with its contract and registration JSON. */
export interface ImplementedSlashCommand<
  Name extends string = string,
  Params = object,
> extends RegisteredCommand<SlashCommandJson> {
  readonly name: Name;
  readonly contract: SlashCommandContract<Name, Params>;
}

class InvalidCommandParams extends Schema.TaggedError<
  InvalidCommandParams,
  { readonly brand: unique symbol }
>()("InvalidCommandParams", {
  command: Schema.String,
  cause: Schema.Defect(),
}) {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const createCommandHost = <Params>(
  component: SlashCommandComponent,
  params: Schema.Codec<Params>,
) =>
  Discord.component({
    name: "CommandHost",
    props: Schema.Struct({
      interaction: Schema.Unknown,
      params,
    }),
    model: Schema.Struct({}),
    message: Schema.Unknown,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      CommandProvider(h, {
        props: {
          interaction: h.props.interaction,
        },
        view: () => component(h, { props: h.props.params }),
      }),
  });

/**
 * Binds a component implementation to a slash command contract.
 *
 * The returned command carries the contract's registration JSON and mounts the
 * component with decoded params whenever the command is invoked.
 */
export const implement = <Name extends string, Params, ComponentType extends Component.Any>(
  contract: SlashCommandContract<Name, Params>,
  options: ImplementSlashCommandOptions<ComponentType> &
    (Params extends Component.Props<ComponentType> ? unknown : { readonly component: never }),
): ImplementedSlashCommand<Name, Params> => bind(contract, options);

/** Binds a contract without re-checking component props. */
export const bind = <Name extends string, Params>(
  contract: SlashCommandContract<Name, Params>,
  options: BindSlashCommandOptions,
): ImplementedSlashCommand<Name, Params> => {
  const Host = createCommandHost(options.component, contract.params);
  const decodeProps = (stored: unknown, current: unknown) => {
    if (!isRecord(stored)) throw new Error(`Stored props for "${contract.name}" are invalid`);
    return {
      interaction: current,
      params: Schema.decodeUnknownSync(contract.params)(stored["params"]),
    };
  };

  const handler = (interaction: DiscordInteraction, client: CommandClient) =>
    Effect.gen(function* () {
      const params = yield* Effect.try({
        try: () => contract.parse(interaction.options),
        catch: (cause) =>
          new InvalidCommandParams({ command: contract.name, cause }),
      });
      const props = { interaction, params };

      if (client.sessions !== undefined) {
        client.registerComponent(contract.name, Host, { decodeProps });
        yield* mountSessionMessageWith(client.wire, interaction, Host, props, {
          store: client.sessions,
          componentKey: contract.name,
          sessionProps: { params },
          build: client.build,
          ...(options.layer === undefined ? {} : { layer: options.layer }),
        }).pipe(Effect.asVoid);
        return;
      }

      yield* mountMessageWith(
        client.wire,
        interaction,
        Host,
        props,
        options.layer === undefined ? {} : { layer: options.layer },
      ).pipe(Effect.asVoid);
    });

  return {
    name: contract.name,
    contract,
    json: contract.toJSON(),
    session: {
      key: contract.name,
      component: Host,
      decodeProps,
    },
    handler,
  };
};
