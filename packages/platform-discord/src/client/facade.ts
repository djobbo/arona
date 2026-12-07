import { Context } from "effect";
import type { DiscordGatewayClientShape } from "../gateway/client";
import type { DiscordWorkerClientShape } from "../worker";

/**
 * The Discord client facade.
 *
 * A gateway layer or an HTTP Worker layer both provide this service. Narrow on
 * `mode` before using gateway-only fields such as `messages`, `dispatch` events
 * or `start`; HTTP clients do not have them.
 */
export type AronaClientShape = DiscordGatewayClientShape | DiscordWorkerClientShape;

export class AronaClient extends Context.Service<AronaClient, AronaClientShape>()(
  "@arona/platform-discord/AronaClient",
) {}
