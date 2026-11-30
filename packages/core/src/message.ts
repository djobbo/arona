// fallow-ignore-file unused-class-member -- public lifecycle accessors for consumers
import type { Renderer } from "@effect/ui";
import { Deferred, Duration, Effect, Exit, Option, Schema, Scope, Semaphore } from "effect";
import { SecureRandom } from "effect/crypto";
import { rootMachine, transition, type RootState } from "./state-machine";
import { TelemetryMetrics, TelemetrySpans, count, withSpan } from "./telemetry";
import type { MessageTarget } from "./target";

/** The session a message root is bound to, if it is resumable. */
export interface RootSession {
  readonly id: string;
  readonly version: number;
}

export interface MessageRenderOptions {
  readonly ephemeral?: boolean;
  readonly unmountAfter?: Duration.Input | undefined;
}

/** What a platform client must expose to route and release message roots. */
export interface MessageRootClient {
  addRoot?(root: BotMessageRoot<any, any, any, any>): void;
  removeInteractionListener(uuid: string): void;
}

export interface BotMessageRootOptions<Host, Message, Snapshot, Interaction> {
  /** The Scope that owns the renderer, target and timer fibers. */
  readonly scope: Scope.Closeable;
  readonly host: Host;
  readonly target: MessageTarget<Message, Snapshot>;
  readonly ref: unknown;
  readonly renderOptions: MessageRenderOptions;
  readonly client: MessageRootClient | undefined;
  readonly interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void, unknown>;
  /** Encodes the mounted tree's current models for a later resume. */
  readonly snapshot: Effect.Effect<Renderer.State>;
  readonly session?: RootSession | undefined;
}

const HostMetadata = Schema.Struct({ platform: Schema.optional(Schema.String) });

const platformOf = (host: unknown): string =>
  Option.match(Schema.decodeUnknownOption(HostMetadata)(host), {
    onNone: () => "unknown",
    onSome: (metadata) => metadata.platform ?? "unknown",
  });

/** Explicit lifecycle for one rendered platform message. */
export class BotMessageRoot<Host, Message, Snapshot, Interaction> {
  readonly uuid = SecureRandom.uuidV4Unsafe();
  readonly #scope: Scope.Closeable;
  readonly #host: Host;
  readonly #target: MessageTarget<Message, Snapshot>;
  readonly #ref: unknown;
  readonly #interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Effect.Effect<void, unknown>;
  readonly #client: MessageRootClient | undefined;
  readonly #snapshot: Effect.Effect<Renderer.State>;
  readonly #interactionLock = Semaphore.makeUnsafe(1);
  readonly #closed = Deferred.makeUnsafe<void>();
  readonly sessionId: string | undefined;
  #sessionVersion: number;
  #state: RootState = "open";
  #closing = false;

  constructor(options: BotMessageRootOptions<Host, Message, Snapshot, Interaction>) {
    this.#scope = options.scope;
    this.#host = options.host;
    this.#target = options.target;
    this.#ref = options.ref;
    this.#interaction = options.interaction;
    this.#client = options.client;
    this.#snapshot = options.snapshot;
    this.sessionId = options.session?.id;
    this.#sessionVersion = options.session?.version ?? 0;
  }

  get host(): Host {
    return this.#host;
  }

  get target(): MessageTarget<Message, Snapshot> {
    return this.#target;
  }

  get interactionRef(): unknown {
    return this.#ref;
  }

  /** `true` while closing or after close, so callers never use a closing root. */
  get closed(): boolean {
    return this.#state !== "open";
  }

  /** The explicit root lifecycle state. */
  get state(): RootState {
    return this.#state;
  }

  /** The state version the platform message currently shows. */
  get sessionVersion(): number {
    return this.#sessionVersion;
  }

  /** Updates the version the host stamps on the next commit. */
  setSessionVersion(version: number): void {
    this.#sessionVersion = version;
  }

  /** Encodes every mounted instance's model, for a later `mount({ state })`. */
  get snapshot(): Effect.Effect<Renderer.State> {
    return this.#snapshot;
  }

  /** Routes one platform interaction through the root's serialized handler. */
  get interactionListener(): (interaction: Interaction) => Effect.Effect<void, unknown> {
    return (interaction) =>
      this.#interactionLock.withPermits(1)(
        Effect.suspend(() => {
          if (this.#state !== "open") return Effect.void;
          const platform = platformOf(this.#host);
          return withSpan(this.#interaction(interaction, this), TelemetrySpans.messageInteraction, {
            kind: "consumer",
            attributes: {
              "messaging.system": platform,
              "arona.message.uuid": this.uuid,
            },
          });
        }),
      );
  }

  /**
   * Explicitly releases the renderer, platform cache, target, timer and client
   * registration. The returned Effect is single-flight: every caller gets the
   * same close, and a second close after completion is a no-op.
   */
  get close(): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#state !== "open") return Effect.void;
      const first = Effect.sync(() => {
        if (this.#closing) return false;
        this.#closing = true;
        return true;
      });
      return Effect.gen({ self: this }, function* () {
        const claimed = yield* first;
        if (!claimed) {
          // Another fiber is closing the same root. Wait for its finalizer.
          yield* Deferred.await(this.#closed);
          return;
        }
        const platform = platformOf(this.#host);
        this.#state = transition(rootMachine, this.#state, "close") ?? "closing";
        this.#target.close();
        this.#client?.removeInteractionListener(this.uuid);
        yield* count(TelemetryMetrics.messagesClosed, 1, {
          "messaging.system": platform,
        });
        yield* Scope.close(this.#scope, Exit.void);
      }).pipe(
        Effect.uninterruptible,
        Effect.withSpan(TelemetrySpans.messageClose, {
          attributes: {
            "messaging.system": platformOf(this.#host),
            "arona.message.uuid": this.uuid,
          },
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#state = transition(rootMachine, this.#state, "closed") ?? "closed";
            Deferred.doneUnsafe(this.#closed, Effect.void);
          }),
        ),
      );
    });
  }
}
