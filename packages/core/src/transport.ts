import { Context, Effect, Schema } from "effect";
import type { Stream } from "effect";
import { CodedErrorFields } from "./error";

/** A capability was requested from a transport that does not support it. */
export class TransportUnsupportedError extends Schema.TaggedError<
  TransportUnsupportedError,
  { readonly brand: unique symbol }
>()("TransportUnsupportedError", {
  capability: Schema.String,
  mode: Schema.String,
  message: Schema.String,
  ...CodedErrorFields,
}) {}

/** Anything with a mode and a capability record. */
export interface ClientFacade<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
> {
  readonly mode: Mode;
  readonly capabilities: Capabilities;
}

/**
 * Fails with a typed error when `capability` is not enabled.
 *
 * Core stays platform-agnostic: the caller supplies the capability record.
 */
export const requireCapability = <
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
>(
  facade: ClientFacade<Mode, Capabilities>,
  capability: keyof Capabilities & string,
): Effect.Effect<void, TransportUnsupportedError> =>
  facade.capabilities[capability]
    ? Effect.void
    : Effect.fail(
        new TransportUnsupportedError({
          capability,
          mode: facade.mode,
          message: `${capability} is not available on the ${facade.mode} transport`,
          code: "transport/unsupported",
          repair: "Choose a transport that supports this feature or guard the call by mode.",
        }),
      );

/** The lifecycle every transport shares. */
export interface BaseTransport<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
> extends ClientFacade<Mode, Capabilities> {
  /** Releases the transport. Also runs when the layer scope closes. */
  readonly stop: Effect.Effect<void>;
}

/** The base a generic transport role service can carry. */
export interface TransportRole extends BaseTransport<string, Readonly<Record<string, boolean>>> {}

/** The structural shape a `PushTransport` role carries. */
export interface PushTransportShape<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
  Event,
  StartError,
> extends BaseTransport<Mode, Capabilities> {
  /** Decoded events, one stream per subscriber. */
  readonly events: Stream.Stream<Event>;
  /** Connects and resolves when the transport is ready. */
  readonly start: Effect.Effect<void, StartError>;
}

/** The structural shape a `RequestTransport` role carries. */
export interface RequestTransportShape<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
  Request,
  Response,
  Error,
> extends BaseTransport<Mode, Capabilities> {
  readonly handler: (request: Request) => Effect.Effect<Response, Error>;
}

/**
 * A long-lived transport that pushes decoded events to subscribers.
 *
 * The shape is supplied by the transport package: it must include `events` and
 * `start` in addition to the base transport fields. The service is provided by
 * the platform layer, so an adapter depends on the semantic role and never on
 * a concrete connection.
 */
export interface PushTransport<Shape extends TransportRole> extends Context.Service<
  PushTransport<Shape>,
  Shape
> {}

/**
 * Creates the `PushTransport` service key for a platform shape.
 *
 * `id` distinguishes two push transports in one process (for example a Discord
 * gateway and a Slack Socket Mode client). The default key is kept for
 * single-platform apps.
 */
export const PushTransport = <Shape extends TransportRole>(id?: string): PushTransport<Shape> =>
  Context.Service<PushTransport<Shape>, Shape>(
    id === undefined
      ? "@arona/core/transport/PushTransport"
      : `@arona/core/transport/PushTransport/${id}`,
  );

/**
 * A request-driven transport that decodes one inbound request at a time.
 *
 * Webhooks, HTTP callbacks and other stateless deployments provide this role.
 * It has no `events` or `start`; the host runtime decides when a request
 * arrives and what to do with the response.
 */
export interface RequestTransport<Shape extends TransportRole> extends Context.Service<
  RequestTransport<Shape>,
  Shape
> {}

/** Creates the `RequestTransport` service key for a platform shape. */
export const RequestTransport = <Shape extends TransportRole>(
  id?: string,
): RequestTransport<Shape> =>
  Context.Service<RequestTransport<Shape>, Shape>(
    id === undefined
      ? "@arona/core/transport/RequestTransport"
      : `@arona/core/transport/RequestTransport/${id}`,
  );

/**
 * The common application-facing client shape for adapters that push events.
 *
 * Push clients have a message stream, a start effect and interaction routing.
 * Request-driven clients intentionally do not implement `PushAdapterClient`;
 * their gap is visible in the type.
 */
export interface PushAdapterClient<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
  Message,
  Interaction,
  StartError,
> extends ClientFacade<Mode, Capabilities> {
  /** Incoming messages, one stream per subscriber. */
  readonly messages: Stream.Stream<Message>;
  /** Starts the inbound transport. */
  readonly start: Effect.Effect<void, StartError>;
  /** Routes one inbound interaction. */
  handleInteraction(
    interaction: Interaction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void>;
  /** Closes the client and its rendered roots. */
  readonly destroy: Effect.Effect<void>;
}

/** The common client shape for request-driven adapters. */
export interface RequestAdapterClient<
  Mode extends string,
  Capabilities extends Readonly<Record<string, boolean>>,
  Interaction,
> extends ClientFacade<Mode, Capabilities> {
  /** Routes one inbound interaction. */
  handleInteraction(
    interaction: Interaction,
    options?: { readonly fresh?: boolean },
  ): Effect.Effect<void>;
  readonly destroy: Effect.Effect<void>;
}
