/**
 * Test utilities for `@arona/store-dynamodb`.
 *
 * `makeFakeDynamo` implements the store's `DynamoLike` surface in memory,
 * including conditional expressions and pagination, so a store can be exercised
 * without an AWS account.
 */
export { makeFakeDynamo, type FakeDynamo, type FakeDynamoConfig } from "./fake";
