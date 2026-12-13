import {
  Chunk,
  Clock,
  Context,
  Effect,
  HashMap,
  HashSet,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";
import { CodedErrorFields } from "@arona/core";
import {
  makeEvent,
  makeEventId,
  type EventInput,
  type EventKind,
  type InspectorEvent,
} from "./schema";
import { makeRedactor, type RedactionPolicy } from "./redaction";

/** The store could not complete an operation. */
export class InspectorStoreError extends Schema.TaggedError<
  InspectorStoreError,
  { readonly brand: unique symbol }
>()("InspectorStoreError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  ...CodedErrorFields,
}) {}

/** A time window, in epoch milliseconds, applied before other filters. */
export interface TimeWindow {
  readonly since?: number | undefined;
  readonly until?: number | undefined;
}

/** Filters accepted by {@link InspectorStoreShape.query}. */
export interface EventQuery extends TimeWindow {
  readonly sessionId?: string | undefined;
  readonly component?: string | undefined;
  readonly platform?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly kind?: EventKind | undefined;
  /** Defaults to newest first. */
  readonly order?: "newest" | "oldest" | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

/** One page of results plus the total number of matches before paging. */
export interface Page<A> {
  readonly items: ReadonlyArray<A>;
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
}

/** Filters accepted by {@link InspectorStoreShape.sessions}. */
export interface SessionQuery extends TimeWindow {
  readonly platform?: string | undefined;
  readonly component?: string | undefined;
  readonly order?: "newest" | "oldest" | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

/** One mounted session's activity inside the queried window. */
export interface SessionSummary {
  readonly sessionId: string;
  readonly platform?: string | undefined;
  readonly component?: string | undefined;
  readonly startedAt: number;
  readonly lastEventAt: number;
  readonly eventCount: number;
  readonly interactionCount: number;
  readonly errorCount: number;
}

/** Filters accepted by {@link InspectorStoreShape.errorGroups}. */
export interface ErrorQuery extends TimeWindow {
  readonly code?: string | undefined;
  readonly limit?: number | undefined;
}

/** Errors sharing one code. */
export interface ErrorGroup {
  readonly code: string;
  readonly count: number;
  readonly sessions: number;
  readonly firstSeen: number;
  readonly lastSeen: number;
  readonly sampleEventId: string;
}

/** Latency for one component. */
export interface ComponentLatency {
  readonly component: string;
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
}

/** Latency summary over the matching events. */
export interface LatencySummary {
  readonly count: number;
  readonly p50?: number | undefined;
  readonly p95?: number | undefined;
  readonly p99?: number | undefined;
  readonly maxMs?: number | undefined;
  readonly byComponent: ReadonlyArray<ComponentLatency>;
}

/** Filters accepted by {@link InspectorStoreShape.latency}. */
export interface LatencyQuery extends TimeWindow {
  readonly component?: string | undefined;
}

/** Counts over one window of buffered events. */
export interface EventStats {
  readonly total: number;
  readonly byKind: Readonly<Record<EventKind, number>>;
  readonly sessions: number;
  readonly errors: number;
  readonly latency: LatencySummary;
  readonly since?: number | undefined;
  readonly until?: number | undefined;
}

/** Buffer and window counts. */
export interface StoreStats extends EventStats {
  readonly capacity: number;
  readonly oldest?: number | undefined;
  readonly newest?: number | undefined;
}

/** The service shape of an inspector store. */
export interface InspectorStoreShape {
  /** Redacts and records one event, returning the stored form. */
  record(input: EventInput): Effect.Effect<InspectorEvent, InspectorStoreError>;
  query(query?: EventQuery): Effect.Effect<Page<InspectorEvent>, InspectorStoreError>;
  get(id: string): Effect.Effect<Option.Option<InspectorEvent>, InspectorStoreError>;
  sessions(query?: SessionQuery): Effect.Effect<Page<SessionSummary>, InspectorStoreError>;
  errorGroups(query?: ErrorQuery): Effect.Effect<ReadonlyArray<ErrorGroup>, InspectorStoreError>;
  latency(query?: LatencyQuery): Effect.Effect<LatencySummary, InspectorStoreError>;
  stats(query?: TimeWindow): Effect.Effect<StoreStats, InspectorStoreError>;
  /** Drops every buffered event. Useful for tests and privacy requests. */
  readonly clear: Effect.Effect<void, InspectorStoreError>;
}

/** The inspector store service. */
export class InspectorStore extends Context.Service<InspectorStore, InspectorStoreShape>()(
  "@arona/inspector/InspectorStore",
) {}

/** Options for the bounded in-memory store. */
export interface MemoryStoreOptions {
  /** Maximum buffered events. Defaults to 5,000. */
  readonly capacity?: number | undefined;
  /** Set `false` to store payloads verbatim. Redaction is on by default. */
  readonly redact?: boolean | undefined;
  /** Extra redaction rules applied before an event is buffered. */
  readonly redaction?: RedactionPolicy | undefined;
}

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 500;

/** Clamps an untrusted page size. */
export const pageLimit = (limit: number | undefined): number => {
  const requested =
    limit === undefined || !Number.isFinite(limit) ? DEFAULT_PAGE_LIMIT : Math.trunc(limit);
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, requested));
};

/** Clamps an untrusted page offset. */
export const pageOffset = (offset: number | undefined): number => {
  if (offset === undefined || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
};

const normalizeCapacity = (capacity: number | undefined): number => {
  const requested =
    capacity === undefined || !Number.isFinite(capacity) ? 5_000 : Math.trunc(capacity);
  return Math.min(1_000_000, Math.max(1, requested));
};

interface StoreState {
  readonly events: Chunk.Chunk<InspectorEvent>;
  readonly byId: HashMap.HashMap<string, InspectorEvent>;
  readonly sessions: HashMap.HashMap<string, HashSet.HashSet<string>>;
  readonly components: HashMap.HashMap<string, HashSet.HashSet<string>>;
  readonly platforms: HashMap.HashMap<string, HashSet.HashSet<string>>;
  readonly errors: HashMap.HashMap<string, HashSet.HashSet<string>>;
}

const emptyState: StoreState = {
  events: Chunk.empty(),
  byId: HashMap.empty(),
  sessions: HashMap.empty(),
  components: HashMap.empty(),
  platforms: HashMap.empty(),
  errors: HashMap.empty(),
};

const addIndex = (
  index: HashMap.HashMap<string, HashSet.HashSet<string>>,
  key: string,
  id: string,
): HashMap.HashMap<string, HashSet.HashSet<string>> => {
  const existing = Option.getOrElse(HashMap.get(index, key), () => HashSet.empty<string>());
  return HashMap.set(key, HashSet.add(id)(existing))(index);
};

const removeIndex = (
  index: HashMap.HashMap<string, HashSet.HashSet<string>>,
  key: string,
  id: string,
): HashMap.HashMap<string, HashSet.HashSet<string>> => {
  const existing = Option.getOrUndefined(HashMap.get(index, key));
  if (existing === undefined) return index;
  const next = HashSet.remove(id)(existing);
  return HashSet.size(next) === 0 ? HashMap.remove(key)(index) : HashMap.set(key, next)(index);
};

const insert = (state: StoreState, event: InspectorEvent, capacity: number): StoreState => {
  let events: Chunk.Chunk<InspectorEvent> = Chunk.append(state.events, event);
  let byId = HashMap.set(event.id, event)(state.byId);
  let sessions = state.sessions;
  let components = state.components;
  let platforms = state.platforms;
  let errors = state.errors;

  if (event.sessionId !== undefined) {
    sessions = addIndex(sessions, event.sessionId, event.id);
  }
  if (event.component !== undefined) {
    components = addIndex(components, event.component, event.id);
  }
  if (event.platform !== undefined) {
    platforms = addIndex(platforms, event.platform, event.id);
  }
  if (event.errorCode !== undefined) {
    errors = addIndex(errors, event.errorCode, event.id);
  }

  if (Chunk.size(events) > capacity) {
    const oldest = Option.getOrUndefined(Chunk.get(events, 0));
    events = Chunk.drop(events, 1);
    if (oldest !== undefined) {
      byId = HashMap.remove(oldest.id)(byId);
      if (oldest.sessionId !== undefined) {
        sessions = removeIndex(sessions, oldest.sessionId, oldest.id);
      }
      if (oldest.component !== undefined) {
        components = removeIndex(components, oldest.component, oldest.id);
      }
      if (oldest.platform !== undefined) {
        platforms = removeIndex(platforms, oldest.platform, oldest.id);
      }
      if (oldest.errorCode !== undefined) {
        errors = removeIndex(errors, oldest.errorCode, oldest.id);
      }
    }
  }

  return { events, byId, sessions, components, platforms, errors };
};

const inWindow = (timestamp: number, query: TimeWindow): boolean =>
  (query.since === undefined || timestamp >= query.since) &&
  (query.until === undefined || timestamp <= query.until);

const forEachEvent = (state: StoreState, visit: (event: InspectorEvent) => void): void => {
  const size = Chunk.size(state.events);
  for (let index = 0; index < size; index++) {
    const event = Option.getOrUndefined(Chunk.get(state.events, index));
    if (event !== undefined) visit(event);
  }
};

const candidateIds = (
  state: StoreState,
  query: EventQuery,
): HashSet.HashSet<string> | undefined => {
  const sets: Array<HashSet.HashSet<string>> = [];
  if (query.sessionId !== undefined) {
    sets.push(
      Option.getOrElse(HashMap.get(state.sessions, query.sessionId), () => HashSet.empty<string>()),
    );
  }
  if (query.component !== undefined) {
    sets.push(
      Option.getOrElse(HashMap.get(state.components, query.component), () =>
        HashSet.empty<string>(),
      ),
    );
  }
  if (query.platform !== undefined) {
    sets.push(
      Option.getOrElse(HashMap.get(state.platforms, query.platform), () => HashSet.empty<string>()),
    );
  }
  if (query.errorCode !== undefined) {
    sets.push(
      Option.getOrElse(HashMap.get(state.errors, query.errorCode), () => HashSet.empty<string>()),
    );
  }
  if (sets.length === 0) return undefined;
  return sets.reduce((all, set) => HashSet.intersection(all, set));
};

const queryEvents = (state: StoreState, query: EventQuery): Page<InspectorEvent> => {
  const limit = pageLimit(query.limit);
  const offset = pageOffset(query.offset);
  const order = query.order ?? "newest";
  const candidates = candidateIds(state, query);
  const size = Chunk.size(state.events);
  const items: Array<InspectorEvent> = [];
  let total = 0;

  for (let cursor = 0; cursor < size; cursor++) {
    const index = order === "newest" ? size - 1 - cursor : cursor;
    const event = Option.getOrUndefined(Chunk.get(state.events, index));
    if (event === undefined) continue;
    if (candidates !== undefined && !HashSet.has(event.id)(candidates)) continue;
    if (query.kind !== undefined && event.kind !== query.kind) continue;
    if (!inWindow(event.timestamp, query)) continue;
    if (total >= offset && items.length < limit) items.push(event);
    total++;
  }

  return { items, total, offset, limit };
};

const sessionSummaries = (state: StoreState, query: SessionQuery): Page<SessionSummary> => {
  const bySession = new Map<string, SessionSummary>();
  forEachEvent(state, (event) => {
    if (event.sessionId === undefined) return;
    if (!inWindow(event.timestamp, query)) return;
    if (query.platform !== undefined && event.platform !== query.platform) return;
    if (query.component !== undefined && event.component !== query.component) return;
    const existing = bySession.get(event.sessionId);
    if (existing === undefined) {
      bySession.set(event.sessionId, {
        sessionId: event.sessionId,
        ...(event.platform === undefined ? {} : { platform: event.platform }),
        ...(event.component === undefined ? {} : { component: event.component }),
        startedAt: event.timestamp,
        lastEventAt: event.timestamp,
        eventCount: 1,
        interactionCount: event.kind === "interaction" ? 1 : 0,
        errorCount: event.kind === "error" ? 1 : 0,
      });
      return;
    }
    bySession.set(event.sessionId, {
      ...existing,
      ...(event.platform === undefined ? {} : { platform: event.platform }),
      ...(event.component === undefined ? {} : { component: event.component }),
      startedAt: Math.min(existing.startedAt, event.timestamp),
      lastEventAt: Math.max(existing.lastEventAt, event.timestamp),
      eventCount: existing.eventCount + 1,
      interactionCount: existing.interactionCount + (event.kind === "interaction" ? 1 : 0),
      errorCount: existing.errorCount + (event.kind === "error" ? 1 : 0),
    });
  });

  const order = query.order ?? "newest";
  const all = [...bySession.values()].sort((left, right) =>
    order === "newest"
      ? right.lastEventAt - left.lastEventAt
      : left.lastEventAt - right.lastEventAt,
  );
  const limit = pageLimit(query.limit);
  const offset = pageOffset(query.offset);
  return { items: all.slice(offset, offset + limit), total: all.length, offset, limit };
};

interface ErrorAccumulator {
  readonly code: string;
  count: number;
  readonly sessions: Set<string>;
  firstSeen: number;
  lastSeen: number;
  readonly sampleEventId: string;
}

const errorGroups = (state: StoreState, query: ErrorQuery): ReadonlyArray<ErrorGroup> => {
  const groups = new Map<string, ErrorAccumulator>();
  forEachEvent(state, (event) => {
    if (event.kind !== "error") return;
    if (!inWindow(event.timestamp, query)) return;
    const code = event.errorCode ?? "error/unknown";
    if (query.code !== undefined && code !== query.code) return;
    const existing = groups.get(code);
    if (existing === undefined) {
      groups.set(code, {
        code,
        count: 1,
        sessions: new Set(event.sessionId === undefined ? [] : [event.sessionId]),
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
        sampleEventId: event.id,
      });
      return;
    }
    existing.count += 1;
    if (event.sessionId !== undefined) existing.sessions.add(event.sessionId);
    existing.firstSeen = Math.min(existing.firstSeen, event.timestamp);
    existing.lastSeen = Math.max(existing.lastSeen, event.timestamp);
  });

  return [...groups.values()]
    .sort((left, right) => right.lastSeen - left.lastSeen)
    .slice(0, pageLimit(query.limit))
    .map((group) => ({
      code: group.code,
      count: group.count,
      sessions: group.sessions.size,
      firstSeen: group.firstSeen,
      lastSeen: group.lastSeen,
      sampleEventId: group.sampleEventId,
    }));
};

const percentile = (sorted: ReadonlyArray<number>, percent: number): number | undefined => {
  if (sorted.length === 0) return undefined;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1),
  );
  return sorted[index];
};

const latencySummary = (
  durations: ReadonlyArray<number>,
  byComponent: ReadonlyMap<string, ReadonlyArray<number>>,
): LatencySummary => {
  const sorted = [...durations].sort((left, right) => left - right);
  const components: Array<ComponentLatency> = [];
  for (const [component, values] of byComponent) {
    const componentSorted = [...values].sort((left, right) => left - right);
    const p50 = percentile(componentSorted, 50);
    const p95 = percentile(componentSorted, 95);
    if (p50 !== undefined && p95 !== undefined) {
      components.push({ component, count: componentSorted.length, p50, p95 });
    }
  }
  components.sort((left, right) => right.count - left.count);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const p99 = percentile(sorted, 99);
  const maxMs = sorted[sorted.length - 1];
  return {
    count: sorted.length,
    ...(p50 === undefined ? {} : { p50 }),
    ...(p95 === undefined ? {} : { p95 }),
    ...(p99 === undefined ? {} : { p99 }),
    ...(maxMs === undefined ? {} : { maxMs }),
    byComponent: components,
  };
};

const collectLatency = (
  state: StoreState,
  query: LatencyQuery,
): { readonly durations: Array<number>; readonly byComponent: Map<string, Array<number>> } => {
  const durations: Array<number> = [];
  const byComponent = new Map<string, Array<number>>();
  forEachEvent(state, (event) => {
    if (event.durationMs === undefined) return;
    if (!inWindow(event.timestamp, query)) return;
    if (query.component !== undefined && event.component !== query.component) return;
    durations.push(event.durationMs);
    if (event.component !== undefined) {
      const values = byComponent.get(event.component) ?? [];
      values.push(event.durationMs);
      byComponent.set(event.component, values);
    }
  });
  return { durations, byComponent };
};

const emptyKindCounts = (): Record<EventKind, number> => ({
  session: 0,
  interaction: 0,
  render: 0,
  edit: 0,
  error: 0,
  command: 0,
  latency: 0,
});

const computeStats = (state: StoreState, capacity: number, query: TimeWindow): StoreStats => {
  const byKind = emptyKindCounts();
  const sessions = new Set<string>();
  let total = 0;
  let oldest: number | undefined;
  let newest: number | undefined;

  forEachEvent(state, (event) => {
    oldest = oldest === undefined ? event.timestamp : Math.min(oldest, event.timestamp);
    newest = newest === undefined ? event.timestamp : Math.max(newest, event.timestamp);
    if (!inWindow(event.timestamp, query)) return;
    total++;
    byKind[event.kind] += 1;
    if (event.sessionId !== undefined) sessions.add(event.sessionId);
  });

  const { durations, byComponent } = collectLatency(state, query);
  return {
    total,
    byKind,
    sessions: sessions.size,
    errors: byKind.error,
    latency: latencySummary(durations, byComponent),
    capacity,
    ...(query.since === undefined ? {} : { since: query.since }),
    ...(query.until === undefined ? {} : { until: query.until }),
    ...(oldest === undefined ? {} : { oldest }),
    ...(newest === undefined ? {} : { newest }),
  };
};

/**
 * Builds a bounded in-memory inspector store.
 *
 * Events are buffered in arrival order and the oldest are evicted once the
 * capacity is reached. Session, component, platform, and error-code indexes
 * narrow queries before the bounded scan, so filters do not copy the store.
 */
export const makeMemoryStore = (
  options: MemoryStoreOptions = {},
): Effect.Effect<InspectorStoreShape> =>
  Effect.gen(function* () {
    const capacity = normalizeCapacity(options.capacity);
    const redact =
      options.redact === false ? (event: InspectorEvent) => event : makeRedactor(options.redaction);
    const state = yield* Ref.make(emptyState);

    const record = (input: EventInput): Effect.Effect<InspectorEvent, InspectorStoreError> =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const base = structuredClone(redact(makeEvent(input, now)));
        const stored = yield* Ref.modify(state, (current) => {
          const event = HashMap.has(current.byId, base.id) ? { ...base, id: makeEventId() } : base;
          return [structuredClone(event), insert(current, event, capacity)];
        });
        return stored;
      });

    return InspectorStore.of({
      record,
      query: (query = {}) =>
        Ref.get(state).pipe(
          Effect.map((current) => {
            const page = queryEvents(current, query);
            return { ...page, items: page.items.map((event) => structuredClone(event)) };
          }),
        ),
      get: (id) =>
        Ref.get(state).pipe(
          Effect.map((current) => Option.map(HashMap.get(current.byId, id), structuredClone)),
        ),
      sessions: (query = {}) =>
        Ref.get(state).pipe(Effect.map((current) => sessionSummaries(current, query))),
      errorGroups: (query = {}) =>
        Ref.get(state).pipe(Effect.map((current) => errorGroups(current, query))),
      latency: (query = {}) =>
        Ref.get(state).pipe(
          Effect.map((current) => {
            const collected = collectLatency(current, query);
            return latencySummary(collected.durations, collected.byComponent);
          }),
        ),
      stats: (query = {}) =>
        Ref.get(state).pipe(Effect.map((current) => computeStats(current, capacity, query))),
      clear: Ref.set(state, emptyState),
    });
  });

/** A bounded in-memory inspector store for an Arona application. */
export const memoryLayer = (options: MemoryStoreOptions = {}): Layer.Layer<InspectorStore> =>
  Layer.effect(InspectorStore, makeMemoryStore(options));
