# `@arona/store-dynamodb`

A durable `MessageSessionStore` for DynamoDB. It implements Arona's session
protocol with conditional writes, a writer lease, TTL expiry, bounded
pagination and an in-store message index.

## Why

Arona resumes interactive messages by rebuilding one rendered message in another
process. That protocol needs compare-and-set: a stale interaction must lose, not
overwrite newer state. DynamoDB can provide that with conditional writes, but the
table and index shape have to agree with the store's access patterns. This
package owns that shape and gives you:

- **Version CAS** on `update`/`setState`, so a concurrent writer gets
  `SessionConflict` instead of losing an update.
- **An atomic writer lease** stored on the session item, so `acquire`, `renew`
  and leases in `update` commit with the same condition as the version check.
- **Expiry by timestamp plus DynamoDB TTL**, so an expired session is rejected
  immediately even though TTL removal is eventual.
- **Bounded active-session pagination** over a sparse GSI, with a strongly
  consistent re-read of every row.
- **Bounded sweep** and an idempotent `close`.
- **No AWS SDK dependency.** Implement five operations over the DocumentClient
  and pass the adapter to `make`.

The same contract is exercised by `@arona/store-conformance`, alongside the Redis,
PostgreSQL, SQLite and D1 stores.

## Use it

```ts
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  DynamoConditionalFailure,
  DynamoRequestError,
  layer,
  type DynamoLike,
} from "@arona/store-dynamodb";
import { Effect, Schema } from "effect";

const isConditionalFailure = (cause: unknown): boolean =>
  Schema.is(Schema.Struct({ name: Schema.String }))(cause) &&
  cause.name === "ConditionalCheckFailedException";

/** Lift one DocumentClient command, mapping the one error the store interprets. */
const lift = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isConditionalFailure(cause)
        ? new DynamoConditionalFailure({ operation })
        : new DynamoRequestError({
            message: `${operation} failed`,
            operation,
            cause,
          }),
  });

const documentClient = (doc: DynamoDBDocumentClient): DynamoLike => ({
  getItem: (request) =>
    lift("GetItem", () => doc.send(new GetCommand(request))).pipe(
      Effect.map((result) => (result.Item === undefined ? {} : { Item: result.Item })),
    ),
  putItem: (request) =>
    lift("PutItem", () => doc.send(new PutCommand(request))).pipe(Effect.asVoid),
  updateItem: (request) =>
    lift("UpdateItem", () => doc.send(new UpdateCommand(request))).pipe(
      Effect.map((result) =>
        result.Attributes === undefined ? {} : { Attributes: result.Attributes },
      ),
    ),
  query: (request) =>
    lift("Query", () => doc.send(new QueryCommand(request))).pipe(
      Effect.map((result) => ({
        ...(result.Items === undefined ? {} : { Items: result.Items }),
        ...(result.LastEvaluatedKey === undefined
          ? {}
          : { LastEvaluatedKey: result.LastEvaluatedKey }),
      })),
    ),
  scan: (request) =>
    lift("Scan", () => doc.send(new ScanCommand(request))).pipe(
      Effect.map((result) => ({
        ...(result.Items === undefined ? {} : { Items: result.Items }),
        ...(result.LastEvaluatedKey === undefined
          ? {}
          : { LastEvaluatedKey: result.LastEvaluatedKey }),
      })),
    ),
});

const dynamo = documentClient(
  DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-1" })),
);

// Pick the store up from the context in a platform client.
const storeLayer = layer(dynamo, { tableName: "arona_message_sessions" });
```

`make(dynamo, options)` returns the `StrongMessageSessionStore` directly when you
do not want a Layer. `options.clock` exists for deterministic tests; production
uses `Date.now` through `@arona/core`'s `nowMillis`.

## Table and index design

One table holds both sessions and the message index. The table key is `pk`
(string).

| Row             | `pk`                       | Other attributes                                                               |
| --------------- | -------------------------- | ------------------------------------------------------------------------------ |
| Session         | `session#<session id>`     | `id`, `version`, `status`, `component`, `build`, `props`, `state`, `timers`, … |
| Message pointer | `message#<platform id>`    | `sessionId`, optional `ttl`, optional `swept`                                  |
| Swept tombstone | same `pk` as the row above | original attributes plus `swept: true` and a short `ttl`                       |

`props`, `state` and the durable `timers` ledger are stored as JSON strings.
Numbers, booleans and strings stay native numbers, booleans and strings.

### Active-session GSI

`active-index` has:

- partition key `active` — the constant string `"1"`;
- sort key `id` — the session id;
- projection: keys only (`id`).

Open sessions carry `active = "1"`. `close` and `sweep` remove the attribute, so
the index is **sparse**: only records a restart could resume are in it.
`listActive` queries the index in id order with `Limit` and
`ExclusiveStartKey`, then re-reads each id with `ConsistentRead: true` before
returning it. That last step matters: a DynamoDB global secondary index cannot
serve a consistent read, so the index is only the ordering and page boundary;
the returned record is always strongly consistent.

`sweep` scans the base table with a filter for closed or expired records and a
bounded `Limit`. Scan pages are not globally id-ordered (DynamoDB scans by
internal partition order), but each call tombstones at most one page in id order
and returns a cursor; iterating the cursor is stable. Remove tombstones with TTL
rather than a scan.

### TTL

Write `ttl` as epoch **seconds** when a session has `expiresAt`. Arona also
checks `expiresAt` on every read and write, so DynamoDB's eventual TTL deletion
never resurrects an expired session. Enable TTL on the base table for the `ttl`
attribute:

```sh
aws dynamodb update-time-to-live \
  --table-name arona_message_sessions \
  --time-to-live-specification "Enabled=true,AttributeName=ttl"
```

### Sweep uses tombstones

The minimal adapter surface has no `DeleteItem`; Arona does not need one. `sweep`
marks a closed or expired row with `swept: true`, removes it from the active
index, drops its writer lease, and sets a short TTL (`tombstoneTtlMs`, one hour
by default). Reads treat a swept row as absent, and `create` may replace one, so
a re-created id works even before DynamoDB removes the tombstone with TTL.
Increase `tombstoneTtlMs` if a resume and a create can race for the same id for
longer than an hour.

The message pointer is a second item. `attachMessage` and an `update` that
changes the message write the session row and then the pointer; a pointer write
failure is reported after the session write committed. The interaction id in
the platform payload remains authoritative, and `findByMessage` is a resume
hint, so a retried attach repairs the pointer.

### Capacity and consistency

- `get`, `update`, `setState`, `attachMessage` and the reads inside `sweep` use
  strongly consistent access. On-demand tables handle this without provisioning.
- Conditional writes fail with `DynamoConditionalFailure`; the store turns that
  into `SessionConflict`, `SessionLeaseLost`, `SessionAlreadyExists` or an
  idempotent close.
- `listActive` costs one index query plus one strongly consistent `GetItem` per
  returned session. Pages are capped at 1 000 records.

## IAM

The client only needs these actions, and only on the table and its GSI:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:Query",
        "dynamodb:Scan"
      ],
      "Resource": [
        "arn:aws:dynamodb:eu-west-1:123456789012:table/arona_message_sessions",
        "arn:aws:dynamodb:eu-west-1:123456789012:table/arona_message_sessions/index/active-index"
      ]
    }
  ]
}
```

`DescribeTable` is only needed by deployment tooling, not by the store.
`DeleteItem` and `BatchWriteItem` are not used. `Scan` is only used by `sweep`;
a bot that never sweeps can omit it.

## Testing

A fake Dynamo is included so a store can be tested without an AWS account:

```ts
import { make } from "@arona/store-dynamodb";
import { makeFakeDynamo } from "@arona/store-dynamodb/testing";

const fake = yield * makeFakeDynamo();
const store = make(fake.dynamo, { clock: () => 1_000 });
```

The fake honours conditional expressions, `SET`/`REMOVE`/`ADD` update clauses,
projections and `ExclusiveStartKey` pagination, and it yields between operations
so concurrent fibers interleave. The package's own suite runs the shared
`@arona/store-conformance` kit plus concurrency checks for CAS and leases.
