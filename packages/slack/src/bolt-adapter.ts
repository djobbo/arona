import { Effect } from "effect";

/**
 * Runs an Arona Effect for a Bolt callback.
 *
 * Slack Bolt only accepts Promise-returning middleware, actions, message
 * handlers, and error handlers. This is the single adapter where an Effect
 * crosses that external boundary; everything else stays Effect-native.
 */
export const runBolt = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);
