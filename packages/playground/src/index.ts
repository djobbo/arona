/**
 * `@arona/playground` renders Arona components for Discord and Slack in the
 * browser without a bot token.
 *
 * Define a playground in your project with `definePlayground` and `scene`:
 *
 * ```ts
 * export default definePlayground({
 *   title: "My components",
 *   scenarios: [scene("counter", { title: "Counter", discord, slack })],
 * });
 * ```
 *
 * Then start it with the `arona-playground` command or with the
 * `createPlayground` helper exported here.
 */
export { definePlayground, platformsOf, scene } from "./descriptor";
export type {
  PlatformDefinition,
  PlatformScene,
  PlaygroundDefinition,
  Scene,
  SceneInput,
} from "./descriptor";

export { close, interact, render, replay, state } from "./playground";
export type { Playground } from "./playground";

export { Engine, makeEngine } from "./engine";
export type {
  EngineShape,
  InteractResult,
  PlatformRender,
  PlatformState,
  RenderResult,
  StateResult,
} from "./engine";

export { PlaygroundError, PlaygroundErrorCode, playgroundError } from "./errors";

export {
  ControlKindSchema,
  ControlSchema,
  InteractRequestSchema,
  LogEntrySchema,
  PlatformSchema,
  PropsOverrideSchema,
  RenderRequestSchema,
  ReplayRequestSchema,
  ReplayStepSchema,
  ScenarioSummarySchema,
  StateRequestSchema,
} from "./protocol";
export type {
  Control,
  ControlKind,
  InteractRequest,
  LogEntry,
  Platform,
  PropsOverride,
  RenderRequest,
  ReplayRequest,
  ReplayStep,
  ScenarioSummary,
  StateRequest,
} from "./protocol";

export { createPlayground } from "./server";
export type { PlaygroundOptions } from "./server";
