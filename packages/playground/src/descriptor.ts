import type { AnyComponent } from "@arona/core";
import type { Layer } from "effect";
import type { Platform } from "./protocol";

/**
 * One platform entry in a scenario: the component, its props and an optional
 * self-contained application layer.
 *
 * The playground mounts the component against the platform's fake transport,
 * so the layer must not require services it cannot build inside the mount.
 */
export interface PlatformDefinition<Props> {
  readonly component: AnyComponent<string, Props>;
  readonly props: Props;
  readonly layer?: Layer.Layer<unknown, never, never> | undefined;
}

/** A platform entry with its props type erased for storage. */
export interface PlatformScene {
  readonly component: AnyComponent;
  readonly props: unknown;
  readonly layer?: Layer.Layer<unknown, never, never> | undefined;
}

/** One editable, renderable scenario shown in the playground. */
export interface Scene {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly discord?: PlatformScene | undefined;
  readonly slack?: PlatformScene | undefined;
}

/** The scenario input, typed so each platform's props match its component. */
export interface SceneInput<DiscordProps = unknown, SlackProps = unknown> {
  readonly title: string;
  readonly description?: string | undefined;
  readonly discord?: PlatformDefinition<DiscordProps> | undefined;
  readonly slack?: PlatformDefinition<SlackProps> | undefined;
}

/** Everything a playground entry module can describe. */
export interface PlaygroundDefinition {
  readonly title?: string | undefined;
  readonly scenarios: ReadonlyArray<Scene>;
}

/** Defines a scenario. Props are checked against the component's props type. */
export const scene = <DiscordProps = unknown, SlackProps = unknown>(
  id: string,
  input: SceneInput<DiscordProps, SlackProps>,
): Scene => ({
  id,
  title: input.title,
  ...(input.description === undefined ? {} : { description: input.description }),
  ...(input.discord === undefined ? {} : { discord: input.discord }),
  ...(input.slack === undefined ? {} : { slack: input.slack }),
});

/**
 * Types a playground entry module. Return it as the module's default export;
 * the playground loads that module through Vite SSR in the browser's project.
 */
export const definePlayground = (definition: PlaygroundDefinition): PlaygroundDefinition =>
  definition;

/** The platforms a scene renders. */
export const platformsOf = (scene: Scene): ReadonlyArray<Platform> => {
  const platforms: Array<Platform> = [];
  if (scene.discord !== undefined) platforms.push("discord");
  if (scene.slack !== undefined) platforms.push("slack");
  return platforms;
};
