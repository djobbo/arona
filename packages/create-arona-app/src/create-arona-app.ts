import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";
import { createMain } from "@arona/cli";
import { aliasNotice } from "./notice";

/**
 * Announces the rename, then runs the CLI's `create` command.
 *
 * Scaffolding lives in `@arona/cli`; this package keeps existing scripts
 * working and points them at the unified command.
 */
export const main = Effect.gen(function* () {
  yield* Console.log(aliasNotice);
  yield* createMain(process.argv.slice(2));
});

NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
