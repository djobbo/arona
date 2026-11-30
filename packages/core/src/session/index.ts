import { Effect, Layer } from "effect";
import type { FileSystem as FileSystemService } from "effect/FileSystem";
import type { Path as PathService } from "effect/Path";
import { fileStore } from "./file";
import { memoryStore } from "./memory";
import {
  MessageSessionStore,
  SessionStoreError,
  nowMillis,
  type MessageSessionStoreShape,
} from "./schema";

export {
  INTERACTION_ID_PREFIX,
  MAX_INTERACTION_ID_LENGTH,
  InteractionIdParts,
  MessageSessionSchema,
  MessageSessionState,
  MessageSessionStore,
  SessionAlreadyExists,
  SessionClosed,
  SessionConflict,
  SessionExpired,
  SessionLeaseLost,
  SessionMessageRef,
  SessionNotFound,
  SessionStoreError,
  encodeInteractionId,
  makeSessionId,
  parseInteractionId,
  type MessageSession,
  type MessageSessionStoreShape,
} from "./schema";

export {
  SessionAdvance,
  SessionMutation,
  advanceError,
  advanceSession,
  checkSessionMutable,
} from "./advance";

/** A per-process store, useful for tests and a single gateway. */
export const layerMemory: Layer.Layer<MessageSessionStore> = Layer.effect(
  MessageSessionStore,
  memoryStore(),
);

/** A memory store with an injected clock, for deterministic tests. */
export const makeMemoryStore = (
  clock: () => number = nowMillis,
): Effect.Effect<MessageSessionStoreShape> => memoryStore(clock);

/** A directory of JSON session files. */
export const layerFile = (
  directory: string,
): Layer.Layer<MessageSessionStore, SessionStoreError, FileSystemService | PathService> =>
  Layer.effect(MessageSessionStore, fileStore(directory));

/** A file store with an injected clock, for deterministic tests. */
export const makeFileStore = (
  directory: string,
  clock: () => number = nowMillis,
): Effect.Effect<MessageSessionStoreShape, SessionStoreError, FileSystemService | PathService> =>
  fileStore(directory, clock);
