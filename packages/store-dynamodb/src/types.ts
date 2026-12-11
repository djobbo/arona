import { Effect, Schema } from "effect";

/**
 * One unmarshalled DynamoDB item.
 *
 * The store hands items to {@link DynamoLike} as plain records and validates
 * every record it reads back with `Schema`, so an adapter can pass the
 * DocumentClient's `Item`, `Attributes` and `Items` through unchanged.
 */
export type DynamoItem = Readonly<Record<string, unknown>>;

export interface DynamoGetRequest {
  readonly TableName: string;
  readonly Key: DynamoItem;
  readonly ConsistentRead?: boolean | undefined;
}

export interface DynamoGetResult {
  readonly Item?: DynamoItem | undefined;
}

export interface DynamoPutRequest {
  readonly TableName: string;
  readonly Item: DynamoItem;
  readonly ConditionExpression?: string | undefined;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>> | undefined;
  readonly ExpressionAttributeValues?: DynamoItem | undefined;
}

export interface DynamoUpdateRequest {
  readonly TableName: string;
  readonly Key: DynamoItem;
  readonly UpdateExpression: string;
  readonly ConditionExpression?: string | undefined;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>> | undefined;
  readonly ExpressionAttributeValues?: DynamoItem | undefined;
  readonly ReturnValues?: "ALL_NEW" | "NONE" | undefined;
}

export interface DynamoUpdateResult {
  readonly Attributes?: DynamoItem | undefined;
}

export interface DynamoQueryRequest {
  readonly TableName: string;
  readonly IndexName?: string | undefined;
  readonly KeyConditionExpression: string;
  readonly FilterExpression?: string | undefined;
  readonly ProjectionExpression?: string | undefined;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>> | undefined;
  readonly ExpressionAttributeValues?: DynamoItem | undefined;
  readonly ExclusiveStartKey?: DynamoItem | undefined;
  readonly Limit?: number | undefined;
  readonly ScanIndexForward?: boolean | undefined;
  readonly ConsistentRead?: boolean | undefined;
}

export interface DynamoQueryResult {
  readonly Items?: ReadonlyArray<DynamoItem> | undefined;
  readonly LastEvaluatedKey?: DynamoItem | undefined;
}

export interface DynamoScanRequest {
  readonly TableName: string;
  readonly FilterExpression?: string | undefined;
  readonly ProjectionExpression?: string | undefined;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>> | undefined;
  readonly ExpressionAttributeValues?: DynamoItem | undefined;
  readonly ExclusiveStartKey?: DynamoItem | undefined;
  readonly Limit?: number | undefined;
  readonly ConsistentRead?: boolean | undefined;
}

export interface DynamoScanResult {
  readonly Items?: ReadonlyArray<DynamoItem> | undefined;
  readonly LastEvaluatedKey?: DynamoItem | undefined;
}

/**
 * A DynamoDB request failed before it could be interpreted.
 *
 * Adapters lift the SDK's transport and validation failures into this error so
 * the store's channel stays one closed Effect union instead of `unknown`.
 */
export class DynamoRequestError extends Schema.TaggedError<
  DynamoRequestError,
  { readonly brand: unique symbol }
>()("DynamoRequestError", {
  message: Schema.String,
  operation: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * A conditional write was rejected by DynamoDB.
 *
 * Adapters map `ConditionalCheckFailedException` to this tag. The store uses it
 * for version compare-and-set, the writer lease and idempotent closes, so the
 * mapping is the only DynamoDB-specific knowledge an adapter needs beyond
 * forwarding a request.
 */
export class DynamoConditionalFailure extends Schema.TaggedError<
  DynamoConditionalFailure,
  { readonly brand: unique symbol }
>()("DynamoConditionalFailure", {
  operation: Schema.String,
}) {}

/** Everything a {@link DynamoLike} adapter can fail with. */
export type DynamoFailure = DynamoRequestError | DynamoConditionalFailure;

/**
 * The five DynamoDB operations the store needs.
 *
 * Implement this over the AWS SDK v3 `DynamoDBDocumentClient` (or any
 * compatible client) and pass it to {@link make}. Request and result fields
 * line up with the DocumentClient's marshalled shapes, so an adapter is a thin
 * `send(new GetCommand(request))` per method. The README has the full adapter.
 */
export interface DynamoLike {
  readonly getItem: (request: DynamoGetRequest) => Effect.Effect<DynamoGetResult, DynamoFailure>;
  readonly putItem: (request: DynamoPutRequest) => Effect.Effect<void, DynamoFailure>;
  readonly updateItem: (
    request: DynamoUpdateRequest,
  ) => Effect.Effect<DynamoUpdateResult, DynamoFailure>;
  readonly query: (request: DynamoQueryRequest) => Effect.Effect<DynamoQueryResult, DynamoFailure>;
  readonly scan: (request: DynamoScanRequest) => Effect.Effect<DynamoScanResult, DynamoFailure>;
}

/** The table and index names the store expects. */
export interface DynamoStoreOptions {
  /** Base table name. Defaults to {@link DEFAULT_TABLE_NAME}. */
  readonly tableName?: string | undefined;
  /** Active-session GSI name. Defaults to {@link DEFAULT_ACTIVE_INDEX}. */
  readonly activeIndexName?: string | undefined;
  /** Millisecond clock, for deterministic tests. */
  readonly clock?: (() => number) | undefined;
  /**
   * How long a swept tombstone stays before DynamoDB TTL removes it. This only
   * needs to outlive an in-flight create or resume for the same id.
   */
  readonly tombstoneTtlMs?: number | undefined;
}

/** The default base table name. */
export const DEFAULT_TABLE_NAME = "arona_message_sessions";

/**
 * The default active-session GSI.
 *
 * Hash key `active` is the constant `"1"` and sort key `id` is the session id.
 * Closed and swept records omit `active`, so the index is sparse.
 */
export const DEFAULT_ACTIVE_INDEX = "active-index";

/** The only value the `active` GSI hash key takes. */
export const ACTIVE_VALUE = "1";
