#!/usr/bin/env node

import { Effect } from "effect";
import { NodeRuntime } from "@effect/platform-node";
import { run } from "@arona/core/cli";

NodeRuntime.runMain(
  run().pipe(
    Effect.catchCause((cause) =>
      Effect.logError("The arona CLI failed", cause).pipe(
        Effect.andThen(Effect.sync(() => process.exit(1))),
      ),
    ),
  ),
);
