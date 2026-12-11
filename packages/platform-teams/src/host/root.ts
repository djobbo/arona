import type { BotMessageRoot } from "@arona/core";
import type { TeamsInvokePayload } from "../transport/types";
import type { TeamsCardSnapshot, TeamsMessage } from "../types";
import type { TeamsHost } from "./index";

/** The explicit lifecycle handle for one Teams message. */
export type TeamsMessageRoot = BotMessageRoot<
  TeamsHost,
  TeamsMessage,
  TeamsCardSnapshot,
  TeamsInvokePayload
>;
