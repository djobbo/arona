import { Effect, Layer, Stream } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { PushTransport, requireCapability } from "./transport";

const capabilities = {
  pushEvents: false,
  sendMessage: true,
} as const;

const facade = { mode: "custom", capabilities } as const;

describe("transport capabilities", () => {
  it.effect("fails with a typed error when a capability is missing", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(requireCapability(facade, "pushEvents"));
      expect(error._tag).toBe("TransportUnsupportedError");
      expect(error.capability).toBe("pushEvents");
      expect(error.mode).toBe("custom");
      expect(error.code).toBe("transport/unsupported");
    }),
  );

  it.effect("succeeds when the capability exists", () => requireCapability(facade, "sendMessage"));

  it.effect("keeps two push transports in one context distinct", () => {
    const transport = (mode: string) => ({
      mode,
      capabilities: { pushEvents: true },
      stop: Effect.void,
      events: Stream.empty,
      start: Effect.void,
    });
    const Discord = PushTransport<ReturnType<typeof transport>>("discord.gateway");
    const Slack = PushTransport<ReturnType<typeof transport>>("slack.socket");
    const discord = transport("discord");
    const slack = transport("slack");

    return Effect.gen(function* () {
      expect(yield* Discord).toBe(discord);
      expect(yield* Slack).toBe(slack);
    }).pipe(
      Effect.provide(Layer.merge(Layer.succeed(Discord, discord), Layer.succeed(Slack, slack))),
    );
  });
});
