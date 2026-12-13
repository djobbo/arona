import { Context, Effect, Layer } from "effect";
import { Renderer } from "effect/ui";

/** What a platform supplies to build its host from the resolved target. */
export interface HostLayerConfig<I, H extends Renderer.Host<any>, Identifier, T, Options> {
  readonly hostTag: Context.Key<I, H>;
  readonly targetTag: Context.Key<Identifier, T>;
  readonly create: (target: T, options: Options) => H;
  readonly hostOptions: Options;
}

/**
 * Provides a platform host and the Effect UI renderer that uses it.
 *
 * The target comes from the environment, so the platform only supplies its
 * tag and how to build the host from the resolved target.
 */
export const hostLayer = <I, H extends Renderer.Host<any>, Identifier, T, Options>(
  config: HostLayerConfig<I, H, Identifier, T, Options>,
): Layer.Layer<I | Renderer.Renderer, never, Identifier> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const target = yield* config.targetTag;
      const host = config.create(target, config.hostOptions);
      const context = yield* Effect.context();

      return Context.add(Context.add(context, config.hostTag, host), Renderer.Renderer, { host });
    }),
  );

/**
 * Provides an existing host and a renderer bound to that same instance.
 *
 * Historical copies and live mounts both use this, so the renderer never
 * resolves a different host than the one the caller holds.
 */
export const hostLayerFrom = <I, H extends Renderer.Host<any>>(
  hostTag: Context.Key<I, H>,
  host: H,
): Layer.Layer<I | Renderer.Renderer> =>
  Layer.merge(Layer.succeed(hostTag, host), Renderer.layer(host));
