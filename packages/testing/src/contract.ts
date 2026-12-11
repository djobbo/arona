import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { requireCapability, type ClientFacade } from "@arona/core";

/**
 * Store conformance lives in `@arona/store-conformance` so every adapter and
 * the test kit agree on one executable contract. Re-exported here so a test
 * imports its whole toolkit from `@arona/testing/contract`.
 */
export {
  describeStoreConformance,
  sessionStoreLifecycle,
  sessionStorePaging,
  type StoreConformanceOptions,
  type StoreUnderTest,
} from "@arona/store-conformance";

/** One mode/capability record a transport advertises. */
export interface TransportCapabilityCase<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
> {
  readonly mode: Mode;
  readonly capabilities: Capabilities;
  readonly supported: ReadonlyArray<keyof Capabilities & string>;
  readonly unsupported: ReadonlyArray<keyof Capabilities & string>;
}

/**
 * Asserts a transport's capability record is honest.
 *
 * Every advertised capability must succeed and every missing capability must
 * fail with `TransportUnsupportedError`, including its mode and repair hint.
 */
export const transportCapabilityContract = <
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
>(options: {
  readonly name: string;
  readonly cases: ReadonlyArray<TransportCapabilityCase<Mode, Capabilities>>;
}): void => {
  describe(`${options.name} transport capabilities`, () => {
    for (const current of options.cases) {
      it.effect(`${current.mode} accepts its advertised capabilities`, () =>
        Effect.gen(function* () {
          const facade: ClientFacade<Mode, Capabilities> = {
            mode: current.mode,
            capabilities: current.capabilities,
          };
          for (const capability of current.supported) {
            yield* requireCapability(facade, capability);
          }
        }),
      );

      it.effect(`${current.mode} rejects capabilities it does not advertise`, () =>
        Effect.gen(function* () {
          const facade: ClientFacade<Mode, Capabilities> = {
            mode: current.mode,
            capabilities: current.capabilities,
          };
          for (const capability of current.unsupported) {
            const exit = yield* Effect.exit(requireCapability(facade, capability));
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
              expect(error).toBeInstanceOf(Error);
              expect(error).toMatchObject({
                capability,
                mode: current.mode,
                code: "transport/unsupported",
              });
            }
          }
        }),
      );
    }
  });
};
