import { Effect, HashMap, Option, Ref, Schema } from "effect";
import {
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
  type DynamoUpdateRequest,
  type DynamoUpdateResult,
} from "../types";

/* -------------------------------------------------------------------------- */
/* Expression lexer                                                           */
/* -------------------------------------------------------------------------- */

type Token =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "name"; readonly text: string }
  | { readonly kind: "value"; readonly text: string }
  | { readonly kind: "operator"; readonly text: string }
  | { readonly kind: "lparen" }
  | { readonly kind: "rparen" }
  | { readonly kind: "comma" };

const isWordChar = (char: string): boolean => /[A-Za-z0-9_]/.test(char);

const tokenize = (expression: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = [];
  let index = 0;

  while (index < expression.length) {
    const char = expression.charAt(index);
    const next = expression.charAt(index + 1);

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === "(") {
      tokens.push({ kind: "lparen" });
      index += 1;
      continue;
    }

    if (char === ")") {
      tokens.push({ kind: "rparen" });
      index += 1;
      continue;
    }

    if (char === ",") {
      tokens.push({ kind: "comma" });
      index += 1;
      continue;
    }

    if (char === "#" || char === ":") {
      let end = index + 1;
      while (end < expression.length && isWordChar(expression.charAt(end))) end += 1;
      const text = expression.slice(index, end);
      tokens.push({ kind: char === "#" ? "name" : "value", text });
      index = end;
      continue;
    }

    const two = `${char}${next}`;
    if (two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ kind: "operator", text: two });
      index += 2;
      continue;
    }

    if (char === "=" || char === "<" || char === ">") {
      tokens.push({ kind: "operator", text: char });
      index += 1;
      continue;
    }

    if (isWordChar(char)) {
      let end = index + 1;
      while (end < expression.length && isWordChar(expression.charAt(end))) end += 1;
      tokens.push({ kind: "word", text: expression.slice(index, end) });
      index = end;
      continue;
    }

    throw new Error(`Unsupported character in expression: ${char}`);
  }

  return tokens;
};

/* -------------------------------------------------------------------------- */
/* Condition evaluation                                                       */
/* -------------------------------------------------------------------------- */

interface ExpressionContext {
  readonly item: DynamoItem | undefined;
  readonly names: Readonly<Record<string, string>>;
  readonly values: DynamoItem;
}

const unsupported = (expression: string): Error =>
  new Error(`Fake Dynamo does not support this expression: ${expression}`);

const attributeName = (token: Token, context: ExpressionContext): string => {
  if (token.kind === "name") {
    const resolved = context.names[token.text];
    if (resolved === undefined) throw new Error(`No name mapping for ${token.text}`);
    return resolved;
  }
  if (token.kind === "word") return token.text;
  throw new Error(`Expected an attribute name, got ${token.kind}`);
};

const attributeValue = (token: Token, context: ExpressionContext): unknown => {
  if (token.kind !== "value") throw new Error(`Expected a value placeholder, got ${token.kind}`);
  if (!(token.text in context.values)) throw new Error(`No value for ${token.text}`);
  return context.values[token.text] ?? null;
};

const attributeOf = (context: ExpressionContext, name: string): unknown =>
  context.item === undefined ? undefined : context.item[name];

const compare = (
  operator: string,
  left: unknown,
  right: unknown,
): boolean => {
  if (left === undefined) return false;
  if (operator === "=") return left === right;
  if (operator === "<>") return left !== right;
  if (typeof left === "number" && typeof right === "number") {
    if (operator === "<") return left < right;
    if (operator === "<=") return left <= right;
    if (operator === ">") return left > right;
    return left >= right;
  }
  if (typeof left === "string" && typeof right === "string") {
    const order = left.localeCompare(right);
    if (operator === "<") return order < 0;
    if (operator === "<=") return order <= 0;
    if (operator === ">") return order > 0;
    return order >= 0;
  }
  return false;
};

/** Evaluates the condition subset the store emits. Unsupported input throws. */
const evaluateCondition = (expression: string, context: ExpressionContext): boolean => {
  const tokens = tokenize(expression);
  let index = 0;

  const peek = (): Token | undefined => tokens[index];

  const expectOperator = (): { readonly kind: "operator"; readonly text: string } => {
    const token = tokens[index];
    if (token === undefined || token.kind !== "operator") {
      throw new Error(`Expected an operator at ${index.toString()} in ${expression}`);
    }
    index += 1;
    return token;
  };

  const expectName = (): { readonly kind: "name"; readonly text: string } => {
    const token = tokens[index];
    if (token === undefined || token.kind !== "name") {
      throw new Error(`Expected an attribute name at ${index.toString()} in ${expression}`);
    }
    index += 1;
    return token;
  };

  const expectValue = (): { readonly kind: "value"; readonly text: string } => {
    const token = tokens[index];
    if (token === undefined || token.kind !== "value") {
      throw new Error(`Expected a value placeholder at ${index.toString()} in ${expression}`);
    }
    index += 1;
    return token;
  };

  const expectLparen = (): void => {
    const token = tokens[index];
    if (token === undefined || token.kind !== "lparen") {
      throw new Error(`Expected "(" at ${index.toString()} in ${expression}`);
    }
    index += 1;
  };

  const expectRparen = (): void => {
    const token = tokens[index];
    if (token === undefined || token.kind !== "rparen") {
      throw new Error(`Expected ")" at ${index.toString()} in ${expression}`);
    }
    index += 1;
  };

  const isWord = (text: string): boolean => {
    const token = peek();
    return token !== undefined && token.kind === "word" && token.text === text;
  };

  const parseOr = (): boolean => {
    let result = parseAnd();
    while (isWord("OR")) {
      index += 1;
      const right = parseAnd();
      result = result || right;
    }
    return result;
  };

  const parseAnd = (): boolean => {
    let result = parseUnary();
    while (isWord("AND")) {
      index += 1;
      const right = parseUnary();
      result = result && right;
    }
    return result;
  };

  const parseUnary = (): boolean => {
    if (isWord("NOT")) {
      index += 1;
      return !parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): boolean => {
    const token = peek();
    if (token === undefined) throw unsupported(expression);

    if (token.kind === "lparen") {
      index += 1;
      const result = parseOr();
      expectRparen();
      return result;
    }

    if (token.kind === "word" && (token.text === "attribute_exists" || token.text === "attribute_not_exists")) {
      const fn = token.text;
      index += 1;
      expectLparen();
      const pathToken = expectName();
      expectRparen();
      const exists = attributeOf(context, attributeName(pathToken, context)) !== undefined;
      return fn === "attribute_exists" ? exists : !exists;
    }

    const pathToken = peek();
    if (pathToken === undefined) throw unsupported(expression);
    if (pathToken.kind !== "name" && pathToken.kind !== "word") throw unsupported(expression);
    index += 1;
    const name = attributeName(pathToken, context);
    const operator = expectOperator();
    const valueToken = expectValue();
    return compare(operator.text, attributeOf(context, name), attributeValue(valueToken, context));
  };

  const result = parseOr();
  if (index !== tokens.length) throw unsupported(expression);
  return result;
};

/* -------------------------------------------------------------------------- */
/* Update evaluation                                                          */
/* -------------------------------------------------------------------------- */

const clauseOf = (text: string): "set" | "remove" | "add" | undefined => {
  if (text === "SET") return "set";
  if (text === "REMOVE") return "remove";
  if (text === "ADD") return "add";
  return undefined;
};

/** Applies the update clause subset the store emits. Unsupported input throws. */
const applyUpdate = (base: DynamoItem, request: DynamoUpdateRequest): DynamoItem => {
  const context: ExpressionContext = {
    item: base,
    names: request.ExpressionAttributeNames ?? {},
    values: request.ExpressionAttributeValues ?? {},
  };
  const tokens = tokenize(request.UpdateExpression);
  const out: Record<string, unknown> = { ...base };
  let index = 0;
  let clause: "set" | "remove" | "add" | undefined;

  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;

    if (token.kind === "comma") {
      index += 1;
      continue;
    }

    if (token.kind === "word") {
      const nextClause = clauseOf(token.text);
      if (nextClause !== undefined) {
        clause = nextClause;
        index += 1;
        continue;
      }
    }

    if (clause === "set") {
      index += 1;
      const operator = tokens[index];
      if (operator === undefined || operator.kind !== "operator" || operator.text !== "=") {
        throw unsupported(request.UpdateExpression);
      }
      index += 1;
      const valueToken = tokens[index];
      if (valueToken === undefined) throw unsupported(request.UpdateExpression);
      index += 1;
      out[attributeName(token, context)] = attributeValue(valueToken, context);
      continue;
    }

    if (clause === "remove") {
      index += 1;
      delete out[attributeName(token, context)];
      continue;
    }

    if (clause === "add") {
      index += 1;
      const valueToken = tokens[index];
      if (valueToken === undefined) throw unsupported(request.UpdateExpression);
      index += 1;
      const name = attributeName(token, context);
      const current = out[name];
      const delta = attributeValue(valueToken, context);
      out[name] =
        typeof current === "number" && typeof delta === "number" ? current + delta : delta;
      continue;
    }

    throw unsupported(request.UpdateExpression);
  }

  return out;
};

/* -------------------------------------------------------------------------- */
/* Item helpers                                                               */
/* -------------------------------------------------------------------------- */

const ItemJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

const cloneItem = (item: DynamoItem): DynamoItem =>
  Schema.decodeSync(ItemJson)(Schema.encodeSync(ItemJson)(item));

const primaryKeyOf = (item: DynamoItem): string | undefined => {
  const value = item["pk"];
  return typeof value === "string" ? value : undefined;
};

const stringAttribute = (item: DynamoItem, name: string): string | undefined => {
  const value = item[name];
  return typeof value === "string" ? value : undefined;
};

const projection = (
  item: DynamoItem,
  expression: string | undefined,
  names: Readonly<Record<string, string>>,
): DynamoItem => {
  if (expression === undefined) return item;
  const projected: Record<string, unknown> = {};
  for (const raw of expression.split(",")) {
    const path = raw.trim();
    if (path === "") continue;
    const name = names[path] ?? path;
    const value = item[name];
    if (value !== undefined) projected[name] = value;
  }
  return projected;
};

/* -------------------------------------------------------------------------- */
/* Fake client                                                                */
/* -------------------------------------------------------------------------- */

export interface FakeDynamoConfig {
  readonly tableName?: string | undefined;
  readonly activeIndexName?: string | undefined;
}

export interface FakeDynamo {
  readonly dynamo: DynamoLike;
  /** A snapshot of every stored item, including session and message-index rows. */
  readonly items: Effect.Effect<ReadonlyArray<DynamoItem>>;
}

/**
 * An in-memory DynamoDB for tests.
 *
 * It honours the conditional expressions, update clauses, projections and
 * `ExclusiveStartKey` pagination the store emits, and it yields between
 * operations so concurrent fibers interleave like real round trips.
 */
export const makeFakeDynamo = (
  config: FakeDynamoConfig = {},
): Effect.Effect<FakeDynamo> =>
  Effect.gen(function* () {
    const tableName = config.tableName ?? DEFAULT_TABLE_NAME;
    const activeIndexName = config.activeIndexName ?? DEFAULT_ACTIVE_INDEX;
    const store = yield* Ref.make(HashMap.empty<string, DynamoItem>());

    const ensureTable = (table: string): Effect.Effect<void, DynamoRequestError> =>
      table === tableName
        ? Effect.void
        : Effect.fail(
            new DynamoRequestError({
              message: `Unknown table ${table}`,
              operation: "table",
            }),
          );

    const ensureIndex = (index: string | undefined): Effect.Effect<void, DynamoRequestError> =>
      index === undefined || index === activeIndexName
        ? Effect.void
        : Effect.fail(
            new DynamoRequestError({
              message: `Unknown index ${index}`,
              operation: "index",
            }),
          );

    const read = (key: string): Effect.Effect<DynamoItem | undefined> =>
      Ref.get(store).pipe(
        Effect.map((items) => {
          const found = HashMap.get(items, key);
          return Option.isSome(found) ? found.value : undefined;
        }),
      );

    const write = (key: string, item: DynamoItem): Effect.Effect<void> =>
      Ref.update(store, HashMap.set(key, item));

    const checkCondition = (
      operation: string,
      request: {
        readonly ConditionExpression?: string | undefined;
        readonly ExpressionAttributeNames?: Readonly<Record<string, string>> | undefined;
        readonly ExpressionAttributeValues?: DynamoItem | undefined;
      },
      current: DynamoItem | undefined,
    ): Effect.Effect<void, DynamoFailure> =>
      Effect.gen(function* () {
        if (request.ConditionExpression === undefined) return;
        const passed = yield* Effect.try({
          try: () =>
            evaluateCondition(request.ConditionExpression ?? "", {
              item: current,
              names: request.ExpressionAttributeNames ?? {},
              values: request.ExpressionAttributeValues ?? {},
            }),
          catch: (cause) =>
            new DynamoRequestError({
              message: `Fake Dynamo could not evaluate a condition: ${request.ConditionExpression ?? ""}`,
              operation,
              cause,
            }),
        });
        if (!passed) return yield* new DynamoConditionalFailure({ operation });
      });

    const orderedItems = (): Effect.Effect<ReadonlyArray<DynamoItem>> =>
      Ref.get(store).pipe(
        Effect.map((items) =>
          [...HashMap.values(items)].sort((left, right) =>
            (primaryKeyOf(left) ?? "").localeCompare(primaryKeyOf(right) ?? ""),
          ),
        ),
      );

    const query = (request: DynamoQueryRequest): Effect.Effect<DynamoQueryResult, DynamoFailure> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        yield* ensureTable(request.TableName);
        yield* ensureIndex(request.IndexName);
        const condition = request.KeyConditionExpression;
        const stored = yield* Ref.get(store);
        const evaluated = yield* Effect.try({
          try: () =>
            [...HashMap.values(stored)]
              .filter((item) => item["active"] !== undefined)
              .filter((item) =>
                evaluateCondition(condition, {
                  item,
                  names: request.ExpressionAttributeNames ?? {},
                  values: request.ExpressionAttributeValues ?? {},
                }),
              ),
          catch: (cause) =>
            new DynamoRequestError({
              message: "Fake Dynamo could not evaluate a key condition",
              operation: "query",
              cause,
            }),
        });

        const cursor = request.ExclusiveStartKey;
        const startId = cursor === undefined ? undefined : stringAttribute(cursor, "id");
        const sorted = [...evaluated].sort((left, right) =>
          (stringAttribute(left, "id") ?? "").localeCompare(stringAttribute(right, "id") ?? ""),
        );
        const candidates =
          startId === undefined
            ? sorted
            : sorted.filter((item) => (stringAttribute(item, "id") ?? "") > startId);
        const limit = request.Limit ?? candidates.length;
        const page = request.ScanIndexForward === false ? [...candidates].reverse() : candidates;
        const items = page.slice(0, limit);
        const last = items[items.length - 1];
        const lastEvaluatedKey =
          page.length > items.length && last !== undefined
            ? {
                ...(primaryKeyOf(last) === undefined ? {} : { pk: primaryKeyOf(last) }),
                ...(stringAttribute(last, "id") === undefined
                  ? {}
                  : { id: stringAttribute(last, "id") }),
              }
            : undefined;

        return {
          Items: items.map((item) =>
            projection(item, request.ProjectionExpression, request.ExpressionAttributeNames ?? {}),
          ),
          ...(lastEvaluatedKey === undefined ? {} : { LastEvaluatedKey: lastEvaluatedKey }),
        };
      });

    const scan = (request: DynamoScanRequest): Effect.Effect<DynamoScanResult, DynamoFailure> =>
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        yield* ensureTable(request.TableName);
        const all = yield* orderedItems();
        const cursor = request.ExclusiveStartKey;
        const startPk = cursor === undefined ? undefined : stringAttribute(cursor, "pk");
        const candidates =
          startPk === undefined
            ? all
            : all.filter((item) => (primaryKeyOf(item) ?? "") > startPk);

        const limit = request.Limit ?? candidates.length;
        const items: Array<DynamoItem> = [];
        let evaluated = 0;
        let lastKey: DynamoItem | undefined;

        for (const item of candidates) {
          if (evaluated === limit) break;
          evaluated += 1;
          lastKey = { pk: primaryKeyOf(item) ?? "" };
          const matches =
            request.FilterExpression === undefined
              ? true
              : yield* Effect.try({
                  try: () =>
                    evaluateCondition(request.FilterExpression ?? "", {
                      item,
                      names: request.ExpressionAttributeNames ?? {},
                      values: request.ExpressionAttributeValues ?? {},
                    }),
                  catch: (cause) =>
                    new DynamoRequestError({
                      message: "Fake Dynamo could not evaluate a filter",
                      operation: "scan",
                      cause,
                    }),
                });
          if (matches) items.push(item);
        }

        const hasMore = candidates.length > evaluated;
        return {
          Items: items.map((item) =>
            projection(item, request.ProjectionExpression, request.ExpressionAttributeNames ?? {}),
          ),
          ...(hasMore && lastKey !== undefined ? { LastEvaluatedKey: lastKey } : {}),
        };
      });

    const dynamo: DynamoLike = {
      getItem: (request: DynamoGetRequest): Effect.Effect<DynamoGetResult, DynamoFailure> =>
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          yield* ensureTable(request.TableName);
          const key = primaryKeyOf(request.Key);
          if (key === undefined) {
            return yield* new DynamoRequestError({
              message: "getItem requires a string pk",
              operation: "getItem",
            });
          }
          const item = yield* read(key);
          return item === undefined ? {} : { Item: cloneItem(item) };
        }),

      putItem: (request: DynamoPutRequest): Effect.Effect<void, DynamoFailure> =>
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          yield* ensureTable(request.TableName);
          const item = cloneItem(request.Item);
          const key = primaryKeyOf(item);
          if (key === undefined) {
            return yield* new DynamoRequestError({
              message: "putItem requires a string pk",
              operation: "putItem",
            });
          }
          const current = yield* read(key);
          yield* checkCondition("putItem", request, current);
          yield* write(key, item);
        }),

      updateItem: (
        request: DynamoUpdateRequest,
      ): Effect.Effect<DynamoUpdateResult, DynamoFailure> =>
        Effect.gen(function* () {
          yield* Effect.yieldNow;
          yield* ensureTable(request.TableName);
          const keyItem = cloneItem(request.Key);
          const key = primaryKeyOf(keyItem);
          if (key === undefined) {
            return yield* new DynamoRequestError({
              message: "updateItem requires a string pk",
              operation: "updateItem",
            });
          }
          const current = yield* read(key);
          yield* checkCondition("updateItem", request, current);
          const updated = yield* Effect.try({
            try: () => ({
              ...applyUpdate(current ?? keyItem, request),
              pk: key,
            }),
            catch: (cause) =>
              new DynamoRequestError({
                message: "Fake Dynamo could not apply an update",
                operation: "updateItem",
                cause,
              }),
          });
          const item = cloneItem(updated);
          yield* write(key, item);
          return request.ReturnValues === "ALL_NEW" ? { Attributes: item } : {};
        }),

      query,
      scan,
    };

    return {
      dynamo,
      items: Ref.get(store).pipe(
        Effect.map((items) => [...HashMap.values(items)].map(cloneItem)),
      ),
    };
  });
