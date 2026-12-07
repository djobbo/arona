import { Effect, Layer, Redacted, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { describe, expect, it } from "vite-plus/test";
import { GatewayService, type GatewayReady } from "./gateway";
import { DiscordRest, type DiscordRestShape } from "./rest";
import { DiscordTransport } from "./transport";
import type { DiscordHttpTransport } from "./transport";

type Assert<T extends true> = T;
type _HttpHasNoEvents = Assert<"events" extends keyof DiscordHttpTransport ? false : true>;
type _HttpHasNoStart = Assert<"start" extends keyof DiscordHttpTransport ? false : true>;

describe("DiscordTransport", () => {
  it("builds an HTTP transport without gateway-only fields", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const transport = yield* DiscordTransport;
        expect(transport.mode).toBe("http");
        expect(transport.capabilities.pushEvents).toBe(false);
        expect(transport.capabilities.requestInteractions).toBe(true);
        expect("events" in transport).toBe(false);
        expect("start" in transport).toBe(false);
      }).pipe(
        Effect.provide(
          DiscordTransport.layerHttp({ token: Redacted.make("test-token") }).pipe(
            Layer.provide(FetchHttpClient.layer),
          ),
        ),
      ),
    ));

  it("releases the Gateway when stop is called", () => {
    let stops = 0;
    const restLayer = Layer.succeed(DiscordRest, {} as DiscordRestShape);
    const gatewayLayer = Layer.effect(
      GatewayService,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            stops++;
          }),
        );
        return GatewayService.of({
          events: Stream.empty,
          ready: Effect.succeed({} as GatewayReady),
          send: () => Effect.void,
        });
      }),
    );
    return Effect.runPromise(
      Effect.gen(function* () {
        const transport = yield* DiscordTransport;
        expect(transport.mode).toBe("gateway");
        yield* transport.stop;
        expect(stops).toBe(1);
      }).pipe(Effect.provide(DiscordTransport.layerGatewayFrom(restLayer, gatewayLayer))),
    );
  });
});
