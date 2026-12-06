import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { SlackWebClient } from "../client";
import { FakeSlackClient } from "../testing";
import type { SlackCommandPayload } from "../types";
import { commandManifest, manifest } from "./manifest";
import { SlackCommand } from "./slack-command";

const fakeCommandPayload = (name = "deploy", text = "api") => {
  const acks: unknown[] = [];
  const payload = {
    ack: async () => {
      acks.push(true);
    },
    command: { command: `/${name}`, text },
    body: { command: `/${name}`, text },
  } as unknown as SlackCommandPayload;
  return { payload, acks };
};

describe("SlackCommand", () => {
  it("declares a manifest entry and runs its handler", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const ran = vi.fn();
        const command = SlackCommand.make(
          "deploy",
          { description: "Deploy a service", usageHint: "[service]" },
          () => Effect.sync(ran),
        );

        expect(command.manifest).toEqual({
          command: "/deploy",
          description: "Deploy a service",
          usage_hint: "[service]",
        });

        const { payload, acks } = fakeCommandPayload();
        yield* command
          .handle({ name: "deploy", text: "api", payload })
          .pipe(Effect.provideService(SlackWebClient, new FakeSlackClient()));

        expect(acks).toHaveLength(1);
        expect(ran).toHaveBeenCalledOnce();
      }),
    ));

  it("logs a handler failure without failing the listener", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const command = SlackCommand.make("explode", { description: "Always fails" }, () =>
          Effect.die(new Error("boom")),
        );
        const { payload, acks } = fakeCommandPayload("explode", "");

        yield* command
          .handle({ name: "explode", text: "", payload })
          .pipe(Effect.provideService(SlackWebClient, new FakeSlackClient()));

        expect(acks).toHaveLength(1);
      }),
    ));

  it("acknowledges a command whose handler returns void", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const command = SlackCommand.make("ping", { description: "Ping" }, () => Effect.void);
        const { payload, acks } = fakeCommandPayload("ping", "");

        yield* command
          .handle({ name: "ping", text: "", payload })
          .pipe(Effect.provideService(SlackWebClient, new FakeSlackClient()));

        expect(acks).toHaveLength(1);
      }),
    ));

  it("rejects names Slack cannot register", () => {
    expect(() =>
      SlackCommand.make("Not A Command", { description: "Bad" }, () => Effect.void),
    ).toThrow(/lowercase/);
  });
});

describe("Slack manifest", () => {
  it("includes commands, scopes and events", () => {
    const ping = SlackCommand.make("ping", { description: "Test the bot" }, () => Effect.void);
    const help = SlackCommand.make(
      "help",
      { description: "Show help", usageHint: "[topic]" },
      () => Effect.void,
    );

    const result = manifest({
      name: "Arona",
      description: "A bot",
      commands: [ping, help],
    });

    expect(result.features.slash_commands).toEqual([ping.manifest, help.manifest]);
    expect(result.features.bot_user).toEqual({ display_name: "Arona", always_online: true });
    expect(result.oauth_config.scopes.bot).toContain("chat:write");
    expect(result.settings.event_subscriptions.bot_events).toContain("message.channels");
    expect(result.settings.interactivity).toEqual({ is_enabled: true });
    expect(result.settings.socket_mode_enabled).toBe(true);
    expect(commandManifest(help)).toEqual(help.manifest);
  });

  it("rejects duplicate commands", () => {
    const command = SlackCommand.make("ping", { description: "One" }, () => Effect.void);
    expect(() => manifest({ name: "Arona", commands: [command, command] })).toThrow(/Duplicate/);
  });

  it("omits slash commands when none are declared", () => {
    expect(manifest({ name: "Arona" }).features.slash_commands).toBeUndefined();
  });
});
