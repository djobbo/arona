import { Effect, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { NodeCrypto } from "@effect/platform-node";
import { Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { SlackTransport } from "./transport";
import type { SlackHttpTransport } from "./transport";
import { makeFakeWebSocketConstructor } from "./testing";

type Assert<T extends true> = T;
type _HttpHasNoEvents = Assert<"events" extends keyof SlackHttpTransport ? false : true>;
type _HttpHasNoStart = Assert<"start" extends keyof SlackHttpTransport ? false : true>;

describe("SlackTransport", () => {
  it("builds a Socket Mode transport with push streams", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const transport = yield* SlackTransport;
        expect(transport.mode).toBe("socket");
        expect(transport.capabilities.pushEvents).toBe(true);
        expect(transport.capabilities.requestInteractions).toBe(false);
        expect("events" in transport).toBe(true);
        expect("handler" in transport).toBe(false);
      }).pipe(
        Effect.provide(
          SlackTransport.layerSocketMode({
            token: Redacted.make("xoxb-test"),
            appToken: Redacted.make("xapp-test"),
          }).pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(makeFakeWebSocketConstructor().layer),
          ),
        ),
      ),
    ));

  it("builds an HTTP transport with a handler and no push streams", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const transport = yield* SlackTransport;
        expect(transport.mode).toBe("http");
        expect(transport.capabilities.requestInteractions).toBe(true);
        expect(transport.capabilities.pushEvents).toBe(false);
        expect("handler" in transport).toBe(true);
        expect("events" in transport).toBe(false);
      }).pipe(
        Effect.provide(
          SlackTransport.layerHttp({
            token: Redacted.make("xoxb-test"),
            signingSecret: Redacted.make("secret"),
          }).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(NodeCrypto.layerMac)),
        ),
      ),
    ));
});
