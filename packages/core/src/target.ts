import { targetMachine, transition, type TargetState } from "./state-machine";
import { Telemetry, TelemetryMetrics, TelemetrySpans, type TelemetryHandle } from "./telemetry";

/**
 * Shared lifecycle for a platform message target.
 *
 * Renderers can commit faster than a chat platform accepts edits, so the
 * target keeps only the newest snapshot and drains it after the in-flight
 * request. This gives last-write-wins semantics without overlapping requests.
 *
 * The send lifecycle is the explicit `idle -> sending -> idle` machine from
 * `state-machine.ts`. `lastSent` is only advanced after a successful send, so
 * a failed edit can be retried by queuing the same snapshot again.
 *
 * Platforms implement `send` for their edit API and `fingerprint` to skip
 * snapshots that did not actually change.
 */
export abstract class BotMessageTarget<Message, Snapshot> {
  /** The platform this target sends to, such as `discord` or `slack`. */
  readonly platform: string;
  readonly #telemetry: TelemetryHandle;
  readonly #ready: Promise<Message>;
  #resolveReady: (message: Message) => void = () => {};
  #rejectReady: (error: unknown) => void = () => {};
  #message: Message | null = null;
  #latest: Snapshot | null = null;
  #lastSent: string | null = null;
  #state: TargetState = "idle";
  #settled = false;
  #skipInitial = false;

  protected constructor(platform = "unknown", telemetry: TelemetryHandle = Telemetry.current()) {
    this.platform = platform;
    this.#telemetry = telemetry;
    this.#ready = new Promise<Message>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
  }

  /** The first platform message, once it has been created. */
  get message(): Message | null {
    return this.#message;
  }

  /** Resolves with the first platform message, or rejects if creation fails. */
  get ready(): Promise<Message> {
    return this.#ready;
  }

  /** The explicit send lifecycle state. */
  get state(): TargetState {
    return this.#state;
  }

  /** Resolves once no request is in flight and no snapshot is queued. */
  async whenIdle(): Promise<void> {
    while (this.#state === "sending" || this.#latest !== null) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (this.#state === "idle" && this.#latest === null) return;
    }
  }

  /** The platform message a subclass should edit, if it exists. */
  protected get currentMessage(): Message | null {
    return this.#message;
  }

  protected get closed(): boolean {
    return this.#state === "closed";
  }

  queue(snapshot: Snapshot): void {
    if (this.#state === "closed") return;
    this.#latest = snapshot;
    if (this.#state === "idle") void this.#drain();
  }

  /** Stops future sends and rejects `ready` if no message was created yet. */
  close(): void {
    if (this.#state === "closed") return;
    this.#state = transition(targetMachine, this.#state, "close") ?? "closed";
    this.#latest = null;
    if (!this.#settled) {
      this.#settled = true;
      this.#rejectReady(new Error("Message closed before it was created"));
    }
  }

  /**
   * Continues an existing platform message instead of creating one.
   *
   * `skipInitial` drops the first rendered state: the caller has just
   * restored it from a session and is about to apply an interaction, so the
   * only edit the user should see is the post-interaction one.
   */
  protected seed(message: Message, options: { readonly skipInitial?: boolean } = {}): void {
    if (this.#settled || this.#state === "closed") return;
    this.#message = message;
    this.#skipInitial = options.skipInitial ?? true;
  }

  /** Creates the first message or edits the existing one. */
  protected abstract send(snapshot: Snapshot): Promise<Message>;

  /** A stable string used to skip snapshots that produce no visible change. */
  protected abstract fingerprint(snapshot: Snapshot): string;

  async #drain(): Promise<void> {
    if (this.#state !== "idle") return;
    this.#state = "sending";

    try {
      while (this.#state === "sending") {
        const snapshot = this.#latest;
        if (snapshot === null) break;
        this.#latest = null;

        const fingerprint = this.fingerprint(snapshot);
        if (this.#skipInitial) {
          this.#skipInitial = false;
          this.#lastSent = fingerprint;
          if (!this.#settled && this.#message !== null) {
            this.#settled = true;
            this.#resolveReady(this.#message);
          }
          continue;
        }
        if (fingerprint === this.#lastSent) continue;

        const operation = this.#message === null ? "send" : "edit";
        const attributes = {
          "messaging.system": this.platform,
          "messaging.operation": operation,
        };

        let message: Message;
        try {
          message = await this.#telemetry.span(
            TelemetrySpans.messageSend,
            { kind: "client", attributes },
            () => this.send(snapshot),
          );
        } catch (error) {
          this.#telemetry.counter(TelemetryMetrics.messageErrors, 1, attributes);
          // Do not poison `lastSent`: the same snapshot may be retried.
          if (!this.#settled) {
            this.#settled = true;
            this.#rejectReady(error);
          }
          break;
        }

        // A close during the request wins: the message may exist, but the
        // target must not resolve `ready` or claim the snapshot was shown.
        // Cast past the loop's narrowing: `close()` can run during the await.
        if ((this.#state as TargetState) === "closed") break;

        this.#lastSent = fingerprint;
        this.#telemetry.counter(TelemetryMetrics.messagesSent, 1, attributes);

        if (!this.#settled) {
          this.#settled = true;
          this.#message = message;
          this.#resolveReady(message);
        }
      }
    } finally {
      if (this.#state === "sending") this.#state = "idle";
    }

    // A queue during the request was folded into `latest`; run one more pass.
    if (this.#state === "idle" && this.#latest !== null) void this.#drain();
  }
}
