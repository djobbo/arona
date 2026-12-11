import { Effect } from "effect";
import type { ToolError } from "./errors";
import { ToolNotFound } from "./errors";
import { type ToolResult, toolNames, tools } from "./tools";

/**
 * The in-process dispatcher.
 *
 * This is the whole "MCP transport" of the package: an MCP server maps
 * `tools/call` to `dispatch(name, args)` and renders the returned text and
 * JSON. There is no socket, no child process, and no provider call.
 */
export const dispatch = (tool: string, input: unknown): Effect.Effect<ToolResult, ToolError> =>
  Effect.suspend(() => {
    const found = tools[tool];
    return found === undefined
      ? Effect.fail(new ToolNotFound({ tool, available: [...toolNames] }))
      : found.run(input);
  });

/** Dispatches one call per entry, preserving order; the first failure wins. */
export const dispatchAll = (
  calls: ReadonlyArray<{ readonly tool: string; readonly input: unknown }>,
): Effect.Effect<ReadonlyArray<ToolResult>, ToolError> =>
  Effect.forEach(calls, (call) => dispatch(call.tool, call.input));
