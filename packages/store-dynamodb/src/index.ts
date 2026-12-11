/**
 * `@arona/store-dynamodb` is the durable session store for DynamoDB.
 *
 * Pass a `DynamoLike` adapter over the AWS SDK v3 DocumentClient to {@link make}
 * or {@link layer}. The store uses conditional writes for session versions and
 * the writer lease, a sparse active-session GSI for resumable pagination, and
 * DynamoDB TTL for expiry. See the README for the table, index and IAM shape.
 */
export { layer, make } from "./store";
export {
  ACTIVE_VALUE,
  DEFAULT_ACTIVE_INDEX,
  DEFAULT_TABLE_NAME,
  DynamoConditionalFailure,
  DynamoRequestError,
  type DynamoFailure,
  type DynamoGetRequest,
  type DynamoGetResult,
  type DynamoItem,
  type DynamoLike,
  type DynamoPutRequest,
  type DynamoQueryRequest,
  type DynamoQueryResult,
  type DynamoScanRequest,
  type DynamoScanResult,
  type DynamoStoreOptions,
  type DynamoUpdateRequest,
  type DynamoUpdateResult,
} from "./types";
