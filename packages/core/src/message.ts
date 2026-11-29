import type { Renderer } from "@effect/ui";
import { Effect, Fiber } from "effect";
import { SecureRandom } from "effect/crypto";
import { rootMachine, transition, type RootState } from "./state-machine";
import { Telemetry, TelemetryMetrics, TelemetrySpans, type TelemetryHandle } from "./telemetry";

/** The session a message root is bound to, if it is resumable. */
export interface RootSession {
  readonly id: string;
  readonly version: number;
}

export interface MessageRenderOptions {
  readonly ephemeral?: boolean;
  readonly unmountAfter?: number;
  /** Telemetry runtime for this message. Defaults to the process-wide runtime. */
  readonly telemetry?: TelemetryHandle | undefined;
}

/** What a platform target must provide to the shared message lifecycle. */
export interface MessageTarget<Message, Snapshot> {
  readonly ready: Promise<Message>;
  queue(snapshot: Snapshot): void;
  close(): void;
}

export interface MessageRootClient {
  addRoot?(root: BotMessageRoot<any, any, any, any>): unknown;
  removeInteractionListener(uuid: string): unknown;
}

export interface BotMessageRootOptions<Host, Message, Snapshot, Interaction> {
  readonly fiber: Fiber.Fiber<never, never>;
  readonly host: Host;
  readonly target: MessageTarget<Message, Snapshot>;
  readonly ref: unknown;
  readonly renderOptions: MessageRenderOptions;
  readonly client: MessageRootClient | undefined;
  readonly interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Promise<void>;
  /** Encodes the mounted tree's current models for a later resume. */
  readonly snapshot: Effect.Effect<Renderer.State>;
  readonly session?: RootSession | undefined;
  readonly telemetry?: TelemetryHandle | undefined;
}

const platformOf = (host: unknown): string => {
  const platform = (host as { platform?: unknown } | null | undefined)?.platform;
  return typeof platform === "string" ? platform : "unknown";
};

/** Explicit lifecycle for one rendered platform message. */
export class BotMessageRoot<Host, Message, Snapshot, Interaction> {
  readonly uuid = SecureRandom.uuidV4Unsafe();
  readonly #fiber: Fiber.Fiber<never, never>;
  readonly #host: Host;
  readonly #target: MessageTarget<Message, Snapshot>;
  readonly #ref: unknown;
  readonly #interaction: (
    interaction: Interaction,
    root: BotMessageRoot<Host, Message, Snapshot, Interaction>,
  ) => Promise<void>;
  readonly #client: MessageRootClient | undefined;
  readonly #snapshot: Effect.Effect<Renderer.State>;
  readonly #telemetry: TelemetryHandle;
  readonly sessionId: string | undefined;
  #sessionVersion: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #state: RootState = "open";
  #closeEffect: Effect.Effect<void> | null = null;

  constructor(options: BotMessageRootOptions<Host, Message, Snapshot, Interaction>) {
    this.#fiber = options.fiber;
    this.#host = options.host;
    this.#target = options.target;
    this.#ref = options.ref;
    this.#interaction = options.interaction;
    this.#client = options.client;
    this.#snapshot = options.snapshot;
    this.#telemetry = options.telemetry ?? Telemetry.current();
    this.sessionId = options.session?.id;
    this.#sessionVersion = options.session?.version ?? 0;

    if (options.renderOptions.unmountAfter) {
      this.#timer = setTimeout(() => void this.unmount(), options.renderOptions.unmountAfter);
    }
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

  interactionListener(interaction: Interaction): Promise<void> {
    if (this.#state !== "open") return Promise.resolve();
    return this.#telemetry.span(
      TelemetrySpans.messageInteraction,
      {
        kind: "consumer",
        attributes: {
          "messaging.system": platformOf(this.#host),
          "arona.message.uuid": this.uuid,
        },
      },
      () => this.#interaction(interaction, this),
    );
  }

  /**
   * Explicitly releases the renderer, platform cache, target, timer and client
   * registration. The returned Effect is single-flight: every caller gets the
   * same close, and a second close after completion is a no-op.
   */
  close(): Effect.Effect<void> {
    if (this.#closeEffect !== null) return this.#closeEffect;
    const platform = platformOf(this.#host);
    this.#closeEffect = Effect.suspend(() => {
      // A second concurrent run must not duplicate cleanup or flip the state
      // to closed before the first run finishes.
      if (this.#state !== "open") return Effect.void;
      this.#state = transition(rootMachine, this.#state, "close") ?? "closed";
      if (this.#timer) {
        clearTimeout(this.#timer);
        this.#timer = null;
      }
      this.#target.close();
      this.#client?.removeInteractionListener(this.uuid);
      return Fiber.interrupt(this.#fiber).pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            this.#telemetry.counter(TelemetryMetrics.messagesClosed, 1, {
              "messaging.system": platform,
            }),
          ),
        ),
        Effect.withSpan(TelemetrySpans.messageClose, {
          attributes: {
            "messaging.system": platform,
            "arona.message.uuid": this.uuid,
          },
        }),
        Effect.ensuring(
          Effect.sync(() => {
            this.#state = transition(rootMachine, this.#state, "closed") ?? "closed";
          }),
        ),
      );
    });
    return this.#closeEffect;
  }

  /** Promise convenience for callers outside Effect. */
  async unmount(): Promise<void> {
    await this.#telemetry.run(this.close());
  }
}
