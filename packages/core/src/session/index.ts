import { Effect, Layer } from "effect";
import type { FileSystem as FileSystemService } from "effect/FileSystem";
import type { Path as PathService } from "effect/Path";
import { fileStore } from "./file";
import { memoryStore } from "./memory";
import {
  MessageSessionStore,
  SessionStoreError,
  nowMillis,
  type StrongMessageSessionStore,
} from "./schema";

export * from "./codec";
export * from "./mutation";

export {
  DEFAULT_SESSION_PAGE_LIMIT,
  INTERACTION_ID_PREFIX,
  MAX_SESSION_PAGE_LIMIT,
  InteractionIdParts,
  MessageSessionSchema,
  MessageSessionState,
  MessageSessionStore,
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionErrorCode,
  SessionExpired,
  SessionLeaseLost,
  SessionMessageRef,
  SessionNotFound,
  SessionRepair,
  SessionStoreError,
  SessionStoreInconsistent,
  TimerKind,
  TimerRecord,
  asStrongStore,
  encodeInteractionId,
  interactionIdError,
  isStrongStore,
  makeSessionId,
  nowMillis,
  parseInteractionId,
  sessionAlreadyExists,
  sessionClosed,
  sessionConflict,
  sessionExpired,
  sessionLeaseLost,
  sessionNotFound,
  sessionPageLimit,
  storeError,
  type Consistency,
  type MessageSession,
  type MessageSessionStoreShape,
  type MutationError,
  type SessionPage,
  type SessionPageOptions,
  type SessionSweepPage,
  type StrongMessageSessionStore,
} from "./schema";

export {
  SessionAdvance,
  SessionMutation,
  advanceError,
  advanceSession,
  checkSessionMutable,
  isActive,
} from "./advance";

export { applySqlSessionSchema, migrateSqlSessionStore, sqlSessionStore } from "./sql";
export type { SessionInsertIgnore, SessionSqlOptions } from "./sql";

/** A per-process store, useful for tests and a single process. */
export const MemoryStore = {
  layer: (
    options: { readonly clock?: (() => number) | undefined } = {},
  ): Layer.Layer<MessageSessionStore> =>
    Layer.effect(MessageSessionStore, memoryStore(options.clock ?? nowMillis)),
  /** A memory store with an injected clock, for deterministic tests. */
  make: (clock: () => number = nowMillis): Effect.Effect<StrongMessageSessionStore> =>
    memoryStore(clock),
} as const;

/** A directory of JSON session files. */
export const FileStore = {
  layer: (
    directory: string,
    options: { readonly clock?: (() => number) | undefined } = {},
  ): Layer.Layer<MessageSessionStore, SessionStoreError, FileSystemService | PathService> =>
    Layer.effect(MessageSessionStore, fileStore(directory, options.clock ?? nowMillis)),
  /** A file store with an injected clock, for deterministic tests. */
  make: (
    directory: string,
    clock: () => number = nowMillis,
  ): Effect.Effect<StrongMessageSessionStore, SessionStoreError, FileSystemService | PathService> =>
    fileStore(directory, clock),
} as const;

/** Short store constructors for composition roots and scaffolds. */
export const Store = {
  memory: MemoryStore.layer,
  file: FileStore.layer,
} as const;
