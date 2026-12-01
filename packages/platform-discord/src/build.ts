import { Context, Option } from "effect";

/** The application build fingerprint used by resumable messages. */
export const BuildId = Context.Reference<Option.Option<string>>("@arona/platform-discord/BuildId", {
  defaultValue: () => Option.none(),
});
