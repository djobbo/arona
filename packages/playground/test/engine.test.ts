import fc from "fast-check";
import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import fixture from "./fixtures/components";
import {
  makeEngine,
  type EngineShape,
  type PlatformRender,
  type RenderResult,
} from "../src/engine";
import type { PlaygroundError } from "../src/errors";
import type { Platform } from "../src/protocol";

const platformRender = (result: RenderResult, platform: Platform): PlatformRender => {
  const found = result.renders.find((render) => render.platform === platform);
  if (found === undefined) throw new Error(`Missing ${platform} render`);
  return found;
};

const textOf = (value: unknown): string => {
  if (Array.isArray(value))
    return value
      .map(textOf)
      .filter((part) => part !== "")
      .join("\n");
  if (typeof value !== "object" || value === null) return "";
  const record: Record<string, unknown> = { ...value };
  const parts: Array<string> = [];
  for (const [key, child] of Object.entries(record)) {
    if ((key === "content" || key === "text") && typeof child === "string") {
      parts.push(child);
    } else {
      parts.push(textOf(child));
    }
  }
  return parts.filter((part) => part !== "").join("\n");
};

const stateMap = (result: RenderResult): ReadonlyArray<Readonly<Record<string, unknown>>> =>
  result.renders.map((render) => ({ ...render.state }));

const errorCode = (error: PlaygroundError): string | undefined => error.code;

const withEngine = <A, E>(
  use: (engine: EngineShape) => Effect.Effect<A, E>,
): Effect.Effect<A, E | PlaygroundError> =>
  Effect.gen(function* () {
    const engine = yield* makeEngine(fixture);
    return yield* use(engine).pipe(Effect.ensuring(engine.release));
  });

describe("playground engine", () => {
  it.effect("renders every scenario platform and lists its controls", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        const result = yield* engine.render({ scenario: "counter" });

        expect(result.scenario.id).toBe("counter");
        expect(result.renders.map((render) => render.platform)).toEqual(["discord", "slack"]);
        expect(textOf(platformRender(result, "discord").payload)).toContain("Count: 0");
        expect(textOf(platformRender(result, "slack").payload)).toContain("Count: 0");

        const discord = platformRender(result, "discord");
        expect(discord.controls).toHaveLength(1);
        expect(discord.controls[0]).toMatchObject({ index: 0, kind: "button", label: "+1" });
        expect(platformRender(result, "slack").controls[0]).toMatchObject({
          index: 0,
          kind: "button",
          label: "+1",
        });
        expect(result.log).toEqual([]);
      }),
    ),
  );

  it.effect("dispatches each platform against its own fake transport", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        const rendered = yield* engine.render({ scenario: "counter" });
        const discordBase = platformRender(rendered, "discord").state;
        const slackBase = platformRender(rendered, "slack").state;

        const afterDiscord = yield* engine.interact({
          scenario: "counter",
          platform: "discord",
          index: 0,
        });
        expect(afterDiscord.entry).toMatchObject({
          seq: 1,
          platform: "discord",
          index: 0,
          label: "+1",
          changed: true,
        });
        expect(textOf(platformRender(afterDiscord, "discord").payload)).toContain("Count: 1");
        expect(textOf(platformRender(afterDiscord, "slack").payload)).toContain("Count: 0");
        expect(platformRender(afterDiscord, "discord").state["/PlaygroundDiscordCounter"]).toEqual({
          count: 1,
        });
        expect(platformRender(afterDiscord, "slack").state["/PlaygroundSlackCounter"]).toEqual({
          count: 0,
        });
        expect(platformRender(afterDiscord, "discord").state).not.toEqual(discordBase);
        expect(platformRender(afterDiscord, "slack").state).toEqual(slackBase);

        const afterSlack = yield* engine.interact({
          scenario: "counter",
          platform: "slack",
          index: 0,
        });
        expect(afterSlack.entry.seq).toBe(2);
        expect(textOf(platformRender(afterSlack, "slack").payload)).toContain("Count: 1");
        expect(platformRender(afterSlack, "slack").state["/PlaygroundSlackCounter"]).toEqual({
          count: 1,
        });
        expect(afterSlack.log).toHaveLength(2);

        const current = yield* engine.state({ scenario: "counter" });
        expect(current.states.map((entry) => entry.platform)).toEqual(["discord", "slack"]);
      }),
    ),
  );

  it.effect("applies edited props per platform and validates them", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        const stepFive = yield* engine.render({
          scenario: "counter",
          props: { discord: { step: 5 } },
        });
        yield* engine.interact({ scenario: "counter", platform: "discord", index: 0 });
        const after = yield* engine.interact({
          scenario: "counter",
          platform: "discord",
          index: 0,
        });
        expect(textOf(platformRender(stepFive, "discord").payload)).toContain("Count: 0");
        expect(textOf(platformRender(after, "discord").payload)).toContain("Count: 10");
        expect(textOf(platformRender(after, "slack").payload)).toContain("Count: 0");

        const invalid = yield* Effect.flip(
          engine.render({ scenario: "counter", props: { discord: { step: "nope" } } }),
        );
        expect(errorCode(invalid)).toBe("playground/invalid-props");
        expect(invalid.repair).toContain("props JSON");
      }),
    ),
  );

  it.effect("surfaces unknown scenarios, renders and controls as coded errors", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        const unknown = yield* Effect.flip(engine.render({ scenario: "missing" }));
        expect(errorCode(unknown)).toBe("playground/scenario-not-found");

        const notRendered = yield* Effect.flip(
          engine.interact({ scenario: "counter", platform: "discord", index: 0 }),
        );
        expect(errorCode(notRendered)).toBe("playground/not-rendered");

        yield* engine.render({ scenario: "counter" });
        const missingControl = yield* Effect.flip(
          engine.interact({ scenario: "counter", platform: "discord", index: 99 }),
        );
        expect(errorCode(missingControl)).toBe("playground/unknown-control");

        yield* engine.render({ scenario: "discord-only" });
        const missingPlatform = yield* Effect.flip(
          engine.interact({ scenario: "discord-only", platform: "slack", index: 0 }),
        );
        expect(errorCode(missingPlatform)).toBe("playground/not-rendered");
      }),
    ),
  );

  it.effect("replays a recorded log into the same states", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        yield* engine.render({ scenario: "counter" });
        yield* engine.interact({ scenario: "counter", platform: "discord", index: 0 });
        yield* engine.interact({ scenario: "counter", platform: "slack", index: 0 });
        const live = yield* engine.interact({
          scenario: "counter",
          platform: "discord",
          index: 0,
        });

        const replayed = yield* engine.replay({
          scenario: "counter",
          steps: live.log.map((entry) => ({
            platform: entry.platform,
            index: entry.index,
            label: entry.label,
          })),
        });

        expect(stateMap(replayed)).toEqual(stateMap(live));
        expect(replayed.log).toHaveLength(3);
        expect(textOf(platformRender(replayed, "discord").payload)).toContain("Count: 2");
        expect(textOf(platformRender(replayed, "slack").payload)).toContain("Count: 1");
      }),
    ),
  );

  it.effect("rejects a replay whose controls no longer match the log", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        yield* engine.render({ scenario: "counter" });
        const error = yield* Effect.flip(
          engine.replay({
            scenario: "counter",
            steps: [{ platform: "discord", index: 0, label: "gone" }],
          }),
        );
        expect(errorCode(error)).toBe("playground/unknown-control");
        expect(error.message).toContain("now reads");
      }),
    ),
  );

  it.effect("releases every mounted root", () =>
    withEngine((engine) =>
      Effect.gen(function* () {
        yield* engine.render({ scenario: "counter" });
        yield* engine.release;
        const error = yield* Effect.flip(engine.state({ scenario: "counter" }));
        expect(errorCode(error)).toBe("playground/not-rendered");
      }),
    ),
  );

  it.effect("replay equals stepping for generated button logs", () =>
    Effect.gen(function* () {
      const logs = fc.sample(
        fc.array(fc.constantFrom<Platform>("discord", "slack"), { maxLength: 5 }),
        { numRuns: 12, seed: 20261211 },
      );

      for (const log of logs) {
        yield* withEngine((engine) =>
          Effect.gen(function* () {
            const steps = log.map((platform) => ({ platform, index: 0 }));
            yield* engine.render({ scenario: "counter" });
            for (const step of steps) {
              yield* engine.interact({
                scenario: "counter",
                platform: step.platform,
                index: step.index,
              });
            }
            const live = yield* engine.state({ scenario: "counter" });

            const replayed = yield* engine.replay({
              scenario: "counter",
              steps,
            });
            expect(replayed.renders.map((render) => ({ ...render.state }))).toEqual(
              live.states.map((entry) => ({ ...entry.state })),
            );
            expect(replayed.log).toHaveLength(log.length);
          }),
        );
      }
    }),
  );
});
