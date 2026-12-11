import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_ACTIVE_INDEX,
  DEFAULT_TABLE_NAME,
  DynamoConditionalFailure,
} from "../types";
import { makeFakeDynamo } from "./fake";

const errorOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isSuccess(exit) ? undefined : Option.getOrUndefined(Cause.findErrorOption(exit.cause));

describe("fake Dynamo", () => {
  it.effect("enforces conditional writes", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      const request = {
        TableName: DEFAULT_TABLE_NAME,
        Item: { pk: "session#a", id: "a", active: "1", version: 1 },
        ConditionExpression: "attribute_not_exists(#pk)",
        ExpressionAttributeNames: { "#pk": "pk" },
      };

      yield* fake.dynamo.putItem(request);
      const duplicate = yield* Effect.exit(fake.dynamo.putItem(request));
      expect(errorOf(duplicate)).toBeInstanceOf(DynamoConditionalFailure);
    }),
  );

  it.effect("applies SET and ADD update clauses", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      yield* fake.dynamo.putItem({
        TableName: DEFAULT_TABLE_NAME,
        Item: { pk: "session#a", id: "a", status: "pending", version: 1 },
      });

      const result = yield* fake.dynamo.updateItem({
        TableName: DEFAULT_TABLE_NAME,
        Key: { pk: "session#a" },
        UpdateExpression: "SET #status = :status ADD #version :one",
        ConditionExpression: "#version = :expected",
        ExpressionAttributeNames: { "#status": "status", "#version": "version" },
        ExpressionAttributeValues: { ":status": "active", ":expected": 1, ":one": 1 },
        ReturnValues: "ALL_NEW",
      });

      expect(result.Attributes?.["status"]).toBe("active");
      expect(result.Attributes?.["version"]).toBe(2);

      const stale = yield* Effect.exit(
        fake.dynamo.updateItem({
          TableName: DEFAULT_TABLE_NAME,
          Key: { pk: "session#a" },
          UpdateExpression: "SET #status = :status",
          ConditionExpression: "#version = :expected",
          ExpressionAttributeNames: { "#status": "status", "#version": "version" },
          ExpressionAttributeValues: { ":status": "closed", ":expected": 1 },
        }),
      );
      expect(errorOf(stale)).toBeInstanceOf(DynamoConditionalFailure);
    }),
  );

  it.effect("paginates the active index with LastEvaluatedKey", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      for (const id of ["a", "b", "c"]) {
        yield* fake.dynamo.putItem({
          TableName: DEFAULT_TABLE_NAME,
          Item: { pk: `session#${id}`, id, active: "1" },
        });
      }

      const first = yield* fake.dynamo.query({
        TableName: DEFAULT_TABLE_NAME,
        IndexName: DEFAULT_ACTIVE_INDEX,
        KeyConditionExpression: "#active = :active",
        ProjectionExpression: "#id",
        ExpressionAttributeNames: { "#active": "active", "#id": "id" },
        ExpressionAttributeValues: { ":active": "1" },
        Limit: 2,
      });
      expect(first.Items).toEqual([{ id: "a" }, { id: "b" }]);
      expect(first.LastEvaluatedKey).toBeDefined();

      const second = yield* fake.dynamo.query({
        TableName: DEFAULT_TABLE_NAME,
        IndexName: DEFAULT_ACTIVE_INDEX,
        KeyConditionExpression: "#active = :active",
        ProjectionExpression: "#id",
        ExpressionAttributeNames: { "#active": "active", "#id": "id" },
        ExpressionAttributeValues: { ":active": "1" },
        Limit: 2,
        ...(first.LastEvaluatedKey === undefined
          ? {}
          : { ExclusiveStartKey: first.LastEvaluatedKey }),
      });
      expect(second.Items).toEqual([{ id: "c" }]);
      expect(second.LastEvaluatedKey).toBeUndefined();
    }),
  );

  it.effect("applies scan limits before the filter and resumes from the cursor", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakeDynamo();
      for (const id of ["a", "b", "c", "d"]) {
        yield* fake.dynamo.putItem({
          TableName: DEFAULT_TABLE_NAME,
          Item: {
            pk: `session#${id}`,
            id,
            ...(id === "b" || id === "d" ? {} : { status: "closed" }),
          },
        });
      }

      const first = yield* fake.dynamo.scan({
        TableName: DEFAULT_TABLE_NAME,
        FilterExpression: "attribute_exists(#status)",
        ExpressionAttributeNames: { "#status": "status" },
        Limit: 2,
      });
      expect(first.Items?.map((item) => item["id"])).toEqual(["a"]);
      expect(first.LastEvaluatedKey).toBeDefined();

      const second = yield* fake.dynamo.scan({
        TableName: DEFAULT_TABLE_NAME,
        FilterExpression: "attribute_exists(#status)",
        ExpressionAttributeNames: { "#status": "status" },
        Limit: 2,
        ...(first.LastEvaluatedKey === undefined
          ? {}
          : { ExclusiveStartKey: first.LastEvaluatedKey }),
      });
      expect(second.Items?.map((item) => item["id"])).toEqual(["c"]);
      expect(second.LastEvaluatedKey).toBeUndefined();
    }),
  );
});
