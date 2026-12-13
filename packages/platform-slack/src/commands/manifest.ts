import type { ImplementedSlackCommand, SlackCommandManifestEntry } from "./slack-command";
import { SlackCommand } from "./slack-command";

export interface SlackManifestOptions {
  /** The app name shown in Slack. */
  readonly name: string;
  /** The app description. */
  readonly description?: string;
  readonly background?: string;
  /** Commands to advertise in the manifest. */
  readonly commands?: ReadonlyArray<ImplementedSlackCommand>;
  /** Bot token scopes. Defaults to the scopes a rendered bot needs. */
  readonly botScopes?: ReadonlyArray<string>;
  /** Bot events to subscribe to. Defaults to the message events the client reads. */
  readonly botEvents?: ReadonlyArray<string>;
  /** Use Socket Mode. Defaults to true. */
  readonly socketMode?: boolean;
}

/** The subset of the Slack app manifest Arona generates. */
export interface SlackManifest {
  readonly display_information: {
    readonly name: string;
    readonly description?: string;
    readonly background_color?: string;
  };
  readonly features: {
    readonly bot_user: {
      readonly display_name: string;
      readonly always_online: boolean;
    };
    readonly slash_commands?: ReadonlyArray<SlackCommandManifestEntry>;
  };
  readonly oauth_config: {
    readonly scopes: {
      readonly bot: ReadonlyArray<string>;
    };
  };
  readonly settings: {
    readonly event_subscriptions: {
      readonly bot_events: ReadonlyArray<string>;
    };
    readonly interactivity: {
      readonly is_enabled: true;
    };
    readonly socket_mode_enabled: boolean;
  };
}

/** Bot scopes a rendered Slack bot needs for messages, views and commands. */
export const defaultBotScopes = [
  "chat:write",
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "views:write",
] as const;

/** Bot events the Slack client reads. */
export const defaultBotEvents = [
  "message.channels",
  "message.groups",
  "message.im",
  "message.mpim",
] as const;

/**
 * Builds a Slack app manifest for Arona.
 *
 * Paste the JSON into Slack's "Create from manifest" flow so the slash
 * commands, scopes and events match the running client.
 */
export const manifest = (options: SlackManifestOptions): SlackManifest => {
  const commands = options.commands ?? [];
  const seen = new Set<string>();
  for (const command of commands) {
    if (seen.has(command.name)) {
      throw new Error(`Duplicate Slack command "/${command.name}"`);
    }
    seen.add(command.name);
  }

  return {
    display_information: {
      name: options.name,
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(options.background === undefined ? {} : { background_color: options.background }),
    },
    features: {
      bot_user: { display_name: options.name, always_online: true },
      ...(commands.length === 0
        ? {}
        : { slash_commands: commands.map((command) => command.manifest) }),
    },
    oauth_config: {
      scopes: { bot: options.botScopes ?? [...defaultBotScopes] },
    },
    settings: {
      event_subscriptions: { bot_events: options.botEvents ?? [...defaultBotEvents] },
      interactivity: { is_enabled: true },
      socket_mode_enabled: options.socketMode ?? true,
    },
  };
};

/** One command's manifest entry, without building the whole app manifest. */
export const commandManifest = (command: ImplementedSlackCommand): SlackCommandManifestEntry =>
  SlackCommand.manifestEntry(command.name, command);
