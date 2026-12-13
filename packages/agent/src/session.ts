import {
  asStrongStore,
  makeSessionId,
  MessageSessionStore,
  type MessageSession,
  type SessionMessageRef,
  type StrongMessageSessionStore,
} from "@arona/core";
import { Clock, Effect, Option, Ref, Schema, Semaphore } from "effect";
import {
  ApprovalAttempt,
  ApprovalCancelAttempt,
  cancelApproval,
  decideApproval,
  type ApprovalCancelInput,
  type ApprovalInput,
} from "./approval";
import type { AgentChannelShape } from "./channel";
import {
  ApprovalAlreadyExists,
  AgentFinished,
  AgentPersistenceError,
  AgentSessionNotFound,
  AgentStateInvalid,
  type AgentError,
} from "./errors";
import {
  type AgentActivityEvent,
  type AgentApprovalCancelInput,
  type AgentApprovalDecisionInput,
  type AgentApprovalRequestInput,
  type AgentCompleteInput,
  type AgentDecision,
  type AgentFailInput,
  type AgentProgressInput,
  type AgentStartInput,
  ProgressEvent,
} from "./event";
import { present, type AgentPresentation } from "./presentation";
import {
  AgentState,
  completeState,
  emptyState,
  expirePendingApprovals,
  failState,
  foldEvent,
  isFinished,
  requestApprovalInState,
  startState,
} from "./state";

/** Props persisted in the message session record. */
const AgentSessionProps = Schema.Struct({
  agent: AgentState,
});

type AgentSessionProps = typeof AgentSessionProps.Type;

const MAX_CONFLICT_RETRIES = 3;

const encodeProps = (state: AgentState): AgentSessionProps => ({
  agent: Schema.encodeSync(AgentState)(state),
});

const persistenceError = (
  sessionId: string,
  message: string,
  cause: unknown,
): AgentPersistenceError =>
  new AgentPersistenceError({
    sessionId,
    message,
    ...(cause === undefined ? {} : { cause }),
  });

const decodeProps = (
  sessionId: string,
  props: unknown,
): Effect.Effect<AgentState, AgentStateInvalid> =>
  Schema.decodeUnknownEffect(AgentSessionProps)(props).pipe(
    Effect.map((decoded) => decoded.agent),
    Effect.mapError(
      (cause) =>
        new AgentStateInvalid({
          sessionId,
          message: "Stored agent props are missing or malformed",
          cause,
        }),
    ),
  );

interface LoadedSession {
  readonly session: MessageSession;
  readonly state: AgentState;
  readonly version: number;
}

const loadSession = (
  store: StrongMessageSessionStore,
  sessionId: string,
): Effect.Effect<LoadedSession, AgentSessionNotFound | AgentPersistenceError | AgentStateInvalid> =>
  Effect.gen(function* () {
    const found = yield* store
      .get(sessionId)
      .pipe(
        Effect.mapError((error) =>
          persistenceError(sessionId, "Could not read the message session", error),
        ),
      );
    if (Option.isNone(found)) {
      return yield* new AgentSessionNotFound({ sessionId });
    }
    const session = found.value;
    const state = yield* decodeProps(sessionId, session.props);
    return { session, state, version: session.version };
  });

interface SessionCell {
  readonly state: AgentState;
  readonly version: number;
}

interface Mutation<A> {
  readonly state: AgentState;
  readonly changed: boolean;
  readonly value: A;
}

const changed = <A>(state: AgentState, value: A): Mutation<A> => ({
  state,
  changed: true,
  value,
});

const unchanged = <A>(state: AgentState, value: A): Mutation<A> => ({
  state,
  changed: false,
  value,
});

export interface AgentSessionOptions {
  /** Where the runtime publishes and repaints the durable message. */
  readonly channel: AgentChannelShape;
  readonly title: string;
  /** Reuse a caller-chosen id instead of generating one. */
  readonly id?: string;
  readonly component?: string;
  readonly build?: string;
  readonly ephemeral?: boolean;
  /** Session record TTL in milliseconds. The run document outlives the message. */
  readonly ttlMs?: number;
}

export interface AgentSessionResumeOptions {
  readonly channel: AgentChannelShape;
}

/** The result of an approval decision. Repeats report `duplicate`. */
export interface ApprovalResult {
  readonly outcome: "accepted" | "duplicate";
  readonly state: AgentState;
}

/**
 * A durable, human-in-the-loop agent message.
 *
 * The session owns one `MessageSession` record. Every mutation folds into an
 * {@link AgentState}, writes it through the store's compare-and-set path, and
 * then repaints the platform message. A restarted process resumes with
 * {@link AgentSession.resume} and keeps the same approval history.
 */
export class AgentSession {
  readonly id: string;
  readonly #store: StrongMessageSessionStore;
  readonly #channel: AgentChannelShape;
  readonly #cell: Ref.Ref<SessionCell>;
  readonly #lock: Semaphore.Semaphore;
  readonly #message: SessionMessageRef;
  readonly #retries: number;

  private constructor(options: {
    readonly id: string;
    readonly store: StrongMessageSessionStore;
    readonly channel: AgentChannelShape;
    readonly cell: Ref.Ref<SessionCell>;
    readonly message: SessionMessageRef;
    readonly retries?: number;
  }) {
    this.id = options.id;
    this.#store = options.store;
    this.#channel = options.channel;
    this.#cell = options.cell;
    this.#message = options.message;
    this.#retries = options.retries ?? MAX_CONFLICT_RETRIES;
    this.#lock = Semaphore.makeUnsafe(1);
  }

  /**
   * Creates the message session, opens the platform message and returns the
   * live runtime.
   */
  static make(
    options: AgentSessionOptions,
  ): Effect.Effect<AgentSession, AgentError, MessageSessionStore> {
    return Effect.gen(function* () {
      const store = yield* asStrongStore(yield* MessageSessionStore);
      const now = yield* Clock.currentTimeMillis;
      const id = options.id ?? makeSessionId();
      const state = emptyState(id, options.title, now);
      const record: MessageSession = {
        id,
        version: 0,
        status: "pending",
        component: options.component ?? "agent",
        build: options.build ?? "",
        props: encodeProps(state),
        ephemeral: options.ephemeral ?? false,
        createdAt: now,
        updatedAt: now,
        ...(options.ttlMs === undefined ? {} : { expiresAt: now + options.ttlMs }),
      };

      yield* store
        .create(record)
        .pipe(
          Effect.mapError((error) =>
            persistenceError(id, "Could not create the agent message session", error),
          ),
        );

      const messaging = options.channel;
      const opened = yield* messaging
        .open({
          sessionId: id,
          title: state.title,
          presentation: present(state, messaging.capabilities),
        })
        .pipe(
          Effect.onError(() =>
            store
              .close(id)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Could not close a failed agent session", cause),
                ),
              ),
          ),
        );

      const attached = yield* store.attachMessage(id, opened).pipe(
        Effect.mapError((error) =>
          persistenceError(id, "Could not attach the platform message", error),
        ),
        Effect.onError(() =>
          store
            .close(id)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not close a failed agent session", cause),
              ),
            ),
        ),
      );

      return new AgentSession({
        id,
        store,
        channel: messaging,
        cell: Ref.makeUnsafe({ state, version: attached.version }),
        message: opened,
      });
    });
  }

  /**
   * Rehydrates an existing run, expires approvals that timed out while the
   * process was down, and repaints the message.
   */
  static resume(
    sessionId: string,
    options: AgentSessionResumeOptions,
  ): Effect.Effect<AgentSession, AgentError, MessageSessionStore> {
    return Effect.gen(function* () {
      const store = yield* asStrongStore(yield* MessageSessionStore);
      const loaded = yield* loadSession(store, sessionId);
      const messaging = options.channel;

      let message = loaded.session.message;
      if (message === undefined) {
        message = yield* messaging.open({
          sessionId,
          title: loaded.state.title,
          presentation: present(loaded.state, messaging.capabilities),
        });
        yield* store
          .attachMessage(sessionId, message)
          .pipe(
            Effect.mapError((error) =>
              persistenceError(sessionId, "Could not attach the platform message on resume", error),
            ),
          );
      }

      const session = new AgentSession({
        id: sessionId,
        store,
        channel: messaging,
        cell: Ref.makeUnsafe({ state: loaded.state, version: loaded.version }),
        message,
      });

      yield* session.expire();
      yield* session.#repaint(yield* Ref.get(session.#cell).pipe(Effect.map((cell) => cell.state)));
      return session;
    });
  }

  /** The current run document. */
  get state(): Effect.Effect<AgentState> {
    return Ref.get(this.#cell).pipe(Effect.map((cell) => cell.state));
  }

  /** The store version the next write expects. */
  get version(): Effect.Effect<number> {
    return Ref.get(this.#cell).pipe(Effect.map((cell) => cell.version));
  }

  /** The platform message this run owns. */
  get message(): SessionMessageRef {
    return this.#message;
  }

  /** The current platform-neutral view. */
  get presentation(): Effect.Effect<AgentPresentation> {
    return this.state.pipe(Effect.map((state) => present(state, this.#channel.capabilities)));
  }

  /** Begins the run. */
  start(input: AgentStartInput = {}): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const next = startState(state, state.title, input.detail, at);
          return changed(next, next);
        }),
      ),
    );
  }

  /** Streams a progress update. */
  progress(input: AgentProgressInput): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const next = foldEvent(
            state,
            ProgressEvent.make({
              label: input.label,
              ...(input.percent === undefined ? {} : { percent: input.percent }),
              ...(input.detail === undefined ? {} : { detail: input.detail }),
            }),
            at,
          );
          return changed(next, next);
        }),
      ),
    );
  }

  /**
   * Streams any activity event: tool calls and results, artifacts, citations,
   * errors and handoffs. Terminal transitions use {@link complete} and
   * {@link fail} instead.
   */
  emit(event: AgentActivityEvent): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const next = foldEvent(state, event, at);
          return changed(next, next);
        }),
      ),
    );
  }

  /** Asks a human to approve or reject. */
  requestApproval(input: AgentApprovalRequestInput): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at): Mutation<AgentState | undefined> => {
          const next = requestApprovalInState(state, input, at);
          return next === undefined
            ? unchanged<AgentState | undefined>(state, undefined)
            : changed(next, next);
        }),
      ),
    ).pipe(
      Effect.filterOrFail(
        (next): next is AgentState => next !== undefined,
        () => new ApprovalAlreadyExists({ sessionId: this.id, approvalId: input.approvalId }),
      ),
    );
  }

  /** Accepts one pending approval. Repeating the same decision is a duplicate. */
  approve(input: AgentApprovalDecisionInput): Effect.Effect<ApprovalResult, AgentError> {
    return this.#decide(input, "approve");
  }

  /** Rejects one pending approval. Repeating the same decision is a duplicate. */
  reject(input: AgentApprovalDecisionInput): Effect.Effect<ApprovalResult, AgentError> {
    return this.#decide(input, "reject");
  }

  /** Cancels one pending approval. */
  cancelApproval(input: AgentApprovalCancelInput): Effect.Effect<AgentState, AgentError> {
    const cancelInput: ApprovalCancelInput = {
      approvalId: input.approvalId,
      actor: input.actor,
      source: input.source,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    };
    return this.#mutate(
      (state) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at): Mutation<ApprovalCancelAttempt> => {
            const attempt = cancelApproval(state, cancelInput, at);
            return {
              state: attempt.state,
              changed: ApprovalCancelAttempt.$is("cancelled")(attempt),
              value: attempt,
            };
          }),
        ),
      { allowFinished: true },
    ).pipe(
      Effect.flatMap((attempt) =>
        ApprovalCancelAttempt.$match(attempt, {
          cancelled: (result) => Effect.succeed(result.state),
          rejected: (result) => Effect.fail(result.error),
        }),
      ),
    );
  }

  /** Marks pending approvals past their deadline as expired. */
  expire(now?: number): Effect.Effect<number, AgentError> {
    return this.#mutate(
      (state) =>
        (now === undefined ? Clock.currentTimeMillis : Effect.succeed(now)).pipe(
          Effect.map((at): Mutation<number> => {
            const result = expirePendingApprovals(state, at);
            return {
              state: result.state,
              changed: result.expired > 0,
              value: result.expired,
            };
          }),
        ),
      { allowFinished: true },
    );
  }

  /** Completes the run and cancels anything still pending. */
  complete(input: AgentCompleteInput = {}): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const next = completeState(state, input.summary, at);
          return changed(next, next);
        }),
      ),
    );
  }

  /** Fails the run and cancels anything still pending. */
  fail(input: AgentFailInput): Effect.Effect<AgentState, AgentError> {
    return this.#mutate((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          const next = failState(state, { message: input.message, code: input.code ?? null }, at);
          return changed(next, next);
        }),
      ),
    );
  }

  /** Re-reads the stored document, for a process that lost a race. */
  refresh(): Effect.Effect<AgentState, AgentError> {
    return Effect.gen({ self: this }, function* () {
      const loaded = yield* loadSession(this.#store, this.id);
      yield* Ref.set(this.#cell, { state: loaded.state, version: loaded.version });
      yield* this.#repaint(loaded.state);
      return loaded.state;
    });
  }

  #decide(
    input: AgentApprovalDecisionInput,
    decision: AgentDecision,
  ): Effect.Effect<ApprovalResult, AgentError> {
    const decisionInput: ApprovalInput = {
      approvalId: input.approvalId,
      decision,
      actor: input.actor,
      source: input.source,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    };
    return this.#mutate(
      (state) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at): Mutation<ApprovalAttempt> => {
            const attempt = decideApproval(state, decisionInput, at);
            return {
              state: attempt.state,
              changed:
                ApprovalAttempt.$is("accepted")(attempt) ||
                attempt.state.revision !== state.revision,
              value: attempt,
            };
          }),
        ),
      { allowFinished: true },
    ).pipe(
      Effect.flatMap((attempt) =>
        ApprovalAttempt.$match(attempt, {
          accepted: (result) =>
            Effect.succeed({ outcome: "accepted", state: result.state } satisfies ApprovalResult),
          duplicate: (result) =>
            Effect.succeed({ outcome: "duplicate", state: result.state } satisfies ApprovalResult),
          rejected: (result) => Effect.fail(result.error),
        }),
      ),
    );
  }

  #mutate<A>(
    apply: (state: AgentState) => Effect.Effect<Mutation<A>, AgentError>,
    options: { readonly allowFinished?: boolean } = {},
  ): Effect.Effect<A, AgentError> {
    return this.#lock.withPermits(1)(this.#attempt(apply, 0, options));
  }

  #attempt<A>(
    apply: (state: AgentState) => Effect.Effect<Mutation<A>, AgentError>,
    attempt: number,
    options: { readonly allowFinished?: boolean },
  ): Effect.Effect<A, AgentError> {
    return Effect.gen({ self: this }, function* () {
      const cell = yield* Ref.get(this.#cell);
      if (options.allowFinished !== true && isFinished(cell.state.status)) {
        return yield* new AgentFinished({ sessionId: this.id, status: cell.state.status });
      }

      const mutation = yield* apply(cell.state);
      if (!mutation.changed) return mutation.value;

      const written = yield* this.#store
        .update(this.id, cell.version, (session) => ({
          ...session,
          props: encodeProps(mutation.state),
          updatedAt: mutation.state.updatedAt,
        }))
        .pipe(
          Effect.map((session) => Option.some<MessageSession>(session)),
          Effect.catchTag("SessionConflict", () => Effect.succeed(Option.none<MessageSession>())),
          Effect.catchTag(
            [
              "SessionNotFound",
              "SessionClosed",
              "SessionExpired",
              "SessionLeaseLost",
              "SessionStoreError",
            ],
            (error) =>
              Effect.fail(persistenceError(this.id, "Could not persist the agent state", error)),
          ),
        );

      if (Option.isNone(written)) {
        if (attempt >= this.#retries) {
          return yield* persistenceError(
            this.id,
            "The agent session changed too often to commit",
            undefined,
          );
        }
        const loaded = yield* loadSession(this.#store, this.id);
        yield* Ref.set(this.#cell, { state: loaded.state, version: loaded.version });
        return yield* this.#attempt(apply, attempt + 1, options);
      }

      yield* Ref.set(this.#cell, { state: mutation.state, version: written.value.version });
      yield* this.#repaint(mutation.state);
      return mutation.value;
    });
  }

  #repaint(state: AgentState): Effect.Effect<void, AgentError> {
    return this.#channel.update(this.#message, present(state, this.#channel.capabilities));
  }
}
