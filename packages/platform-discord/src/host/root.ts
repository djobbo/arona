import type { BotMessageRoot } from "@arona/core";
import type { DiscordInteraction, DiscordMessage } from "../model";
import type { DiscordHost } from "./index";
import type { MessageSnapshot } from "../types";

/** The explicit lifecycle handle for one Discord message. */
export type DiscordMessageRoot = BotMessageRoot<
  DiscordHost,
  DiscordMessage,
  MessageSnapshot,
  DiscordInteraction
>;
