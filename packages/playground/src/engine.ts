import type { AnyComponent } from "@arona/core";
import { mountMessage as mountDiscordMessage } from "@arona/platform-discord";
import { FakeChannel, fakeButtonInteraction } from "@arona/platform-discord/testing";
import { mountMessage as mountSlackMessage, SlackWebClient } from "@arona/platform-slack";
import { fakeAction, FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import {
  Chunk,
  Clock,
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import type { Layer as LayerType } from "effect";
import type { Renderer } from "effect/ui";
import { controlsFromDiscord, controlsFromSlack } from "./controls";
import {
  platformsOf,
  type PlaygroundDefinition,
  type PlatformScene,
  type Scene,
} from "./descriptor";
import { PlaygroundErrorCode, playgroundError, type PlaygroundError } from "./errors";
import type {
  Control,
  InteractRequest,
  LogEntry,
  Platform,
  PropsOverride,
  RenderRequest,
  ReplayRequest,
  ScenarioSummary,
  StateRequest,
} from "./protocol";

/** One rendered platform panel. */
export interface PlatformRender {
  readonly platform: Platform;
  /** Props the mount used, after schema decoding. */
  readonly props: unknown;
  /** The wire payload the platform would send or edit. */
  readonly payload: unknown;
  /** Controls the payload exposes and the host routes, in payload order. */
  readonly controls: ReadonlyArray<Control>;
  /** The renderer's model for every mounted instance, keyed by path. */
  readonly state: Renderer.State;
}

/** Everything the playground knows after a render, interaction or reset. */
export interface RenderResult {
  readonly scenario: ScenarioSummary;
  readonly renders: ReadonlyArray<PlatformRender>;
  readonly log: ReadonlyArray<LogEntry>;
}

/** A render that also reports the interaction it just dispatched. */
export interface InteractResult extends RenderResult {
  readonly entry: LogEntry;
}

/** One platform's state, for the inspector. */
export interface PlatformState {
  readonly platform: Platform;
  readonly props: unknown;
  readonly state: Renderer.State;
}

/** The current state of a rendered scenario. */
export interface StateResult {
  readonly scenario: ScenarioSummary;
  readonly states: ReadonlyArray<PlatformState>;
}

/** The playground engine behind the browser API and the programmatic API. */
export interface EngineShape {
  readonly title: string;
  readonly scenarios: ReadonlyArray<ScenarioSummary>;
  readonly render: (request: RenderRequest) => Effect.Effect<RenderResult, PlaygroundError>;
  readonly interact: (request: InteractRequest) => Effect.Effect<InteractResult, PlaygroundError>;
  readonly state: (request: StateRequest) => Effect.Effect<StateResult, PlaygroundError>;
  readonly replay: (request: ReplayRequest) => Effect.Effect<RenderResult, PlaygroundError>;
  readonly release: Effect.Effect<void>;
}

/** The engine service, for callers that prefer layers over a handle. */
export class Engine extends Context.Service<Engine, EngineShape>()("@arona/playground/Engine") {
  static readonly layer = (
    definition: PlaygroundDefinition,
  ): Layer.Layer<Engine, PlaygroundError> => Layer.effect(Engine, makeEngine(definition));
}

interface MountedPlatform {
  readonly platform: Platform;
  readonly props: unknown;
  readonly payload: () => unknown;
  readonly controls: () => ReadonlyArray<Control>;
  readonly dispatch: (control: Control) => Effect.Effect<void, PlaygroundError>;
  readonly state: Effect.Effect<Renderer.State>;
  readonly close: Effect.Effect<void>;
}

interface MountedScenario {
  readonly scene: Scene;
  readonly platforms: ReadonlyArray<MountedPlatform>;
  readonly log: Ref.Ref<Chunk.Chunk<LogEntry>>;
  readonly sequence: Ref.Ref<number>;
}

const summaryOf = (scene: Scene): ScenarioSummary => ({
  id: scene.id,
  title: scene.title,
  ...(scene.description === undefined ? {} : { description: scene.description }),
  platforms: platformsOf(scene),
});

const decodeProps = (
  component: AnyComponent,
  props: unknown,
): Effect.Effect<unknown, PlaygroundError> =>
  Schema.decodeUnknownEffect(component.definition.props)(props).pipe(
    Effect.mapError((cause) =>
      playgroundError("render", "Props do not match the component's props schema", cause, {
        code: PlaygroundErrorCode.props,
        repair: "Edit the props JSON to match the component.",
      }),
    ),
  );

const layerOption = (
  platform: PlatformScene,
): { readonly layer?: LayerType.Layer<unknown, never, never> } =>
  platform.layer === undefined ? {} : { layer: platform.layer };

const mountDiscordPlatform = (
  platform: PlatformScene,
  props: unknown,
): Effect.Effect<MountedPlatform, PlaygroundError> =>
  Effect.gen(function* () {
    const channel = new FakeChannel();
    const { root } = yield* mountDiscordMessage(
      channel.asRef(),
      platform.component,
      props,
      layerOption(platform),
    ).pipe(
      Effect.mapError((cause) =>
        playgroundError("render", "Discord could not render the scenario", cause, {
          code: PlaygroundErrorCode.render,
          repair: "Check the component's view and any layer it needs.",
        }),
      ),
    );

    const payload = (): unknown => {
      const snapshot = root.host.snapshot();
      return { components: snapshot.components, files: snapshot.files };
    };

    return {
      platform: "discord",
      props,
      payload,
      controls: () => controlsFromDiscord(payload(), new Set(root.host.interactionIds())),
      dispatch: (control) =>
        root.interactionListener(fakeButtonInteraction(control.id)).pipe(
          Effect.mapError((cause) =>
            playgroundError("dispatch", "Discord could not dispatch the interaction", cause, {
              code: PlaygroundErrorCode.dispatch,
            }),
          ),
        ),
      state: root.snapshot,
      close: root.close,
    } satisfies MountedPlatform;
  });

const mountSlackPlatform = (
  platform: PlatformScene,
  props: unknown,
): Effect.Effect<MountedPlatform, PlaygroundError> =>
  Effect.gen(function* () {
    const client = new FakeSlackClient();
    const { root } = yield* mountSlackMessage(
      messageRef(),
      platform.component,
      props,
      layerOption(platform),
    ).pipe(
      Effect.provideService(SlackWebClient, client),
      Effect.mapError((cause) =>
        playgroundError("render", "Slack could not render the scenario", cause, {
          code: PlaygroundErrorCode.render,
          repair: "Check the component's view and any layer it needs.",
        }),
      ),
    );

    const payload = (): unknown => ({ blocks: root.host.snapshot() });

    return {
      platform: "slack",
      props,
      payload,
      controls: () => controlsFromSlack(payload(), new Set(root.host.interactionIds())),
      dispatch: (control) =>
        root.interactionListener(fakeAction(control.id).payload).pipe(
          Effect.mapError((cause) =>
            playgroundError("dispatch", "Slack could not dispatch the interaction", cause, {
              code: PlaygroundErrorCode.dispatch,
            }),
          ),
        ),
      state: root.snapshot,
      close: root.close,
    } satisfies MountedPlatform;
  });

const closeMounted = (mounted: MountedScenario): Effect.Effect<void> =>
  Effect.forEach(mounted.platforms, (platform) => platform.close, { discard: true });

const overrideFor = (
  props: PropsOverride | undefined,
  platform: Platform,
): Option.Option<unknown> => {
  if (props === undefined) return Option.none();
  return Object.hasOwn(props, platform) ? Option.some(props[platform]) : Option.none();
};

const propsFor = (platform: PlatformScene, override: Option.Option<unknown>): unknown =>
  Option.getOrElse(override, () => platform.props);

const mountScenario = (
  scene: Scene,
  overrides: (platform: Platform) => Option.Option<unknown>,
): Effect.Effect<MountedScenario, PlaygroundError> => {
  const platforms: Array<MountedPlatform> = [];

  const mountPlatform = (
    platform: Platform,
    definition: PlatformScene,
  ): Effect.Effect<void, PlaygroundError> =>
    Effect.gen(function* () {
      const decoded = yield* decodeProps(
        definition.component,
        propsFor(definition, overrides(platform)),
      );
      const mounted =
        platform === "discord"
          ? yield* mountDiscordPlatform(definition, decoded)
          : yield* mountSlackPlatform(definition, decoded);
      platforms.push(mounted);
    });

  return Effect.gen(function* () {
    if (scene.discord !== undefined) yield* mountPlatform("discord", scene.discord);
    if (scene.slack !== undefined) yield* mountPlatform("slack", scene.slack);
    return {
      scene,
      platforms,
      log: yield* Ref.make(Chunk.empty<LogEntry>()),
      sequence: yield* Ref.make(0),
    } satisfies MountedScenario;
  }).pipe(
    Effect.onError(() =>
      Effect.forEach(platforms, (platform) => platform.close, { discard: true }),
    ),
  );
};

const renderPlatform = (mounted: MountedPlatform): Effect.Effect<PlatformRender> =>
  Effect.map(mounted.state, (state) => ({
    platform: mounted.platform,
    props: mounted.props,
    payload: mounted.payload(),
    controls: mounted.controls(),
    state,
  }));

const snapshotOf = (mounted: MountedScenario): Effect.Effect<RenderResult> =>
  Effect.gen(function* () {
    const renders = yield* Effect.forEach(mounted.platforms, renderPlatform);
    const log = Chunk.toReadonlyArray(yield* Ref.get(mounted.log));
    return { scenario: summaryOf(mounted.scene), renders, log };
  });

const requireScene = (
  scenarios: ReadonlyArray<Scene>,
  id: string,
): Effect.Effect<Scene, PlaygroundError> => {
  const found = scenarios.find((scene) => scene.id === id);
  return found === undefined
    ? Effect.fail(
        playgroundError("render", `No scenario named "${id}"`, new Error("Unknown scenario"), {
          code: PlaygroundErrorCode.scenario,
          repair: "List the scenarios with GET /api/info and pass one of those ids.",
        }),
      )
    : Effect.succeed(found);
};

const requirePlatform = (
  mounted: MountedScenario,
  platform: Platform,
): Effect.Effect<MountedPlatform, PlaygroundError> => {
  const found = mounted.platforms.find((candidate) => candidate.platform === platform);
  return found === undefined
    ? Effect.fail(
        playgroundError(
          "interact",
          `The scenario "${mounted.scene.id}" has no ${platform} render`,
          new Error("Missing platform"),
          {
            code: PlaygroundErrorCode.notRendered,
            repair: `Add a ${platform} component to the scenario and render it first.`,
          },
        ),
      )
    : Effect.succeed(found);
};

const interactMounted = (
  mounted: MountedScenario,
  platform: Platform,
  index: number,
  expectedLabel: Option.Option<string>,
): Effect.Effect<InteractResult, PlaygroundError> =>
  Effect.gen(function* () {
    const target = yield* requirePlatform(mounted, platform);
    const controls = target.controls();
    const control = controls[index];
    if (control === undefined) {
      return yield* playgroundError(
        "interact",
        `No control at index ${index} on ${platform}`,
        new Error("Unknown control"),
        {
          code: PlaygroundErrorCode.control,
          repair: "Re-render the scenario and choose one of the controls it lists.",
        },
      );
    }
    if (control.kind !== "button") {
      return yield* playgroundError(
        "interact",
        `The control "${control.label}" is a ${control.kind}, and the playground dispatches buttons`,
        new Error("Unsupported control"),
        {
          code: PlaygroundErrorCode.control,
          repair: "Use a button, or dispatch the payload from a custom client.",
        },
      );
    }
    if (control.disabled) {
      return yield* playgroundError(
        "interact",
        `The control "${control.label}" is disabled`,
        new Error("Disabled control"),
        {
          code: PlaygroundErrorCode.control,
          repair: "Enable the control or record the log from a live render.",
        },
      );
    }
    if (Option.isSome(expectedLabel) && expectedLabel.value !== control.label) {
      return yield* playgroundError(
        "replay",
        `Control ${index} now reads "${control.label}" instead of "${expectedLabel.value}"`,
        new Error("Control changed"),
        {
          code: PlaygroundErrorCode.control,
          repair: "The component changed since the log was recorded; record a new log.",
        },
      );
    }

    const before = JSON.stringify(target.payload());
    yield* target.dispatch(control);
    const changed = before !== JSON.stringify(target.payload());
    const seq = (yield* Ref.get(mounted.sequence)) + 1;
    yield* Ref.set(mounted.sequence, seq);
    const entry: LogEntry = {
      seq,
      platform,
      index: control.index,
      id: control.id,
      label: control.label,
      at: yield* Clock.currentTimeMillis,
      changed,
    };
    yield* Ref.update(mounted.log, Chunk.append(entry));
    const result = yield* snapshotOf(mounted);
    return Object.assign(result, { entry });
  });

const validateDefinition = (
  definition: PlaygroundDefinition,
): Effect.Effect<ReadonlyArray<Scene>, PlaygroundError> =>
  Effect.gen(function* () {
    if (definition.scenarios.length === 0) {
      return yield* playgroundError(
        "load",
        "The entry module defines no scenarios",
        new Error("Empty playground"),
        {
          code: PlaygroundErrorCode.entry,
          repair: "Add a scene to definePlayground({ scenarios: [...] }).",
        },
      );
    }
    const ids = new Set<string>();
    for (const scenario of definition.scenarios) {
      if (scenario.id === "") {
        return yield* playgroundError(
          "load",
          "A scenario has an empty id",
          new Error("Empty scenario id"),
          { code: PlaygroundErrorCode.entry, repair: "Give every scene a non-empty id." },
        );
      }
      if (ids.has(scenario.id)) {
        return yield* playgroundError(
          "load",
          `Two scenarios share the id "${scenario.id}"`,
          new Error("Duplicate scenario id"),
          {
            code: PlaygroundErrorCode.duplicateScenario,
            repair: "Use a different id for each scene.",
          },
        );
      }
      ids.add(scenario.id);
      if (scenario.discord === undefined && scenario.slack === undefined) {
        return yield* playgroundError(
          "load",
          `The scenario "${scenario.id}" has no platform renders`,
          new Error("Empty scenario"),
          {
            code: PlaygroundErrorCode.entry,
            repair: "Add a discord or slack entry with a component.",
          },
        );
      }
    }
    return definition.scenarios;
  });

/** Builds the engine for one playground definition. */
export const makeEngine = (
  definition: PlaygroundDefinition,
): Effect.Effect<EngineShape, PlaygroundError> =>
  Effect.gen(function* () {
    const scenarios = yield* validateDefinition(definition);
    const sessions = yield* Ref.make(HashMap.empty<string, MountedScenario>());
    const lock = yield* Semaphore.make(1);

    const current = (id: string): Effect.Effect<MountedScenario, PlaygroundError> =>
      Effect.gen(function* () {
        const found = HashMap.get(yield* Ref.get(sessions), id);
        return yield* Option.isSome(found)
          ? Effect.succeed(found.value)
          : playgroundError("render", `The scenario "${id}" is not rendered`, new Error(id), {
              code: PlaygroundErrorCode.notRendered,
              repair: "Render the scenario before reading or interacting with it.",
            });
      });

    const begin = (
      scene: Scene,
      overrides: (platform: Platform) => Option.Option<unknown>,
    ): Effect.Effect<MountedScenario, PlaygroundError> =>
      Effect.gen(function* () {
        const previous = HashMap.get(yield* Ref.get(sessions), scene.id);
        if (Option.isSome(previous)) {
          yield* closeMounted(previous.value);
          yield* Ref.update(sessions, HashMap.remove(scene.id));
        }
        const mounted = yield* mountScenario(scene, overrides);
        yield* Ref.update(sessions, HashMap.set(scene.id, mounted));
        return mounted;
      });

    const render = (request: RenderRequest): Effect.Effect<RenderResult, PlaygroundError> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const scene = yield* requireScene(scenarios, request.scenario);
          const mounted = yield* begin(scene, (platform) => overrideFor(request.props, platform));
          return yield* snapshotOf(mounted);
        }),
      );

    const interact = (request: InteractRequest): Effect.Effect<InteractResult, PlaygroundError> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const mounted = yield* current(request.scenario);
          return yield* interactMounted(mounted, request.platform, request.index, Option.none());
        }),
      );

    const state = (request: StateRequest): Effect.Effect<StateResult, PlaygroundError> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const mounted = yield* current(request.scenario);
          const selected =
            request.platform === undefined
              ? mounted.platforms
              : [yield* requirePlatform(mounted, request.platform)];
          const states = yield* Effect.forEach(selected, (platform) =>
            Effect.map(platform.state, (models) => ({
              platform: platform.platform,
              props: platform.props,
              state: models,
            })),
          );
          return { scenario: summaryOf(mounted.scene), states };
        }),
      );

    const replay = (request: ReplayRequest): Effect.Effect<RenderResult, PlaygroundError> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const scene = yield* requireScene(scenarios, request.scenario);
          const mounted = yield* begin(scene, (platform) => overrideFor(request.props, platform));
          for (const step of request.steps) {
            yield* interactMounted(
              mounted,
              step.platform,
              step.index,
              step.label === undefined ? Option.none() : Option.some(step.label),
            );
          }
          return yield* snapshotOf(mounted);
        }),
      );

    const release: Effect.Effect<void> = lock.withPermits(1)(
      Effect.gen(function* () {
        const entries = Array.from(HashMap.values(yield* Ref.get(sessions)));
        yield* Effect.forEach(entries, closeMounted, { discard: true });
        yield* Ref.set(sessions, HashMap.empty<string, MountedScenario>());
      }),
    );

    return {
      title: definition.title ?? "Arona playground",
      scenarios: scenarios.map(summaryOf),
      render,
      interact,
      state,
      replay,
      release,
    } satisfies EngineShape;
  });
