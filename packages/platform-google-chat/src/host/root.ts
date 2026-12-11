import type { BotMessageRoot } from "@arona/core";
import type { GoogleChatMessage, GoogleChatMessagePayload } from "../schema";
import type { GoogleChatActionPayload } from "../transport/types";
import type { GoogleChatHost } from "./index";

/** The explicit lifecycle handle for one Google Chat message. */
export type GoogleChatMessageRoot = BotMessageRoot<
  GoogleChatHost,
  GoogleChatMessage,
  GoogleChatMessagePayload,
  GoogleChatActionPayload
>;
