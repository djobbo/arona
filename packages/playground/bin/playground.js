#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { main } from "@arona/playground/cli";

NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
