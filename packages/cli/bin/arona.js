#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { main } from "../dist/index.js";

NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
