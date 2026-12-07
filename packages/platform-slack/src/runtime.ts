import { nodeRuntime } from "@arona/core/node";

/** Runtime service profiles for the runtimes Arona ships. */
export const runtime = {
  /** Node: Fetch HTTP client plus the `ws` WebSocket constructor. */
  node: nodeRuntime,
} as const;
