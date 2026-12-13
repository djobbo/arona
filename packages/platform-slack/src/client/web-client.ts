import * as Context from "effect/Context";
import type { SlackWebClientShape } from "../types";

/** The Slack Web API surface a rendered message or command uses. */
export class SlackWebClient extends Context.Service<SlackWebClient, SlackWebClientShape>()(
  "@arona/platform-slack/client/SlackWebClient",
) {}
