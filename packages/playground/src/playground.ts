import type { Effect } from "effect";
import type { EngineShape, InteractResult, RenderResult, StateResult } from "./engine";
import type { PlaygroundError } from "./errors";
import type { InteractRequest, RenderRequest, ReplayRequest, StateRequest } from "./protocol";

/**
 * A running playground: a Vite server, the browser UI and the engine that
 * mounts components against the platform fakes.
 *
 * `engine` is the internal bridge the free functions and HTTP routes use.
 * Call `render`, `interact`, `state`, `replay` and `close` rather than reaching
 * into it.
 */
export interface Playground {
  readonly url: string;
  readonly title: string;
  readonly engine: EngineShape;
  readonly close: Effect.Effect<void>;
}

/** Mounts a scenario and returns both platform renders. */
export const render = (
  playground: Playground,
  request: RenderRequest,
): Effect.Effect<RenderResult, PlaygroundError> => playground.engine.render(request);

/** Dispatches the button at `index` and returns the new renders and log. */
export const interact = (
  playground: Playground,
  request: InteractRequest,
): Effect.Effect<InteractResult, PlaygroundError> => playground.engine.interact(request);

/** Reads the current models of a rendered scenario. */
export const state = (
  playground: Playground,
  request: StateRequest,
): Effect.Effect<StateResult, PlaygroundError> => playground.engine.state(request);

/** Re-mounts a scenario and replays a recorded log from the start. */
export const replay = (
  playground: Playground,
  request: ReplayRequest,
): Effect.Effect<RenderResult, PlaygroundError> => playground.engine.replay(request);

/** Stops the server and releases every mounted component. */
export const close = (playground: Playground): Effect.Effect<void> => playground.close;
