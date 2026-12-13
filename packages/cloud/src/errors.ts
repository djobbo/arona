import { Schema } from "effect";
import { ErrorCodes } from "./plan";

/** Stable error identity and repair hint, shared with Arona's other packages. */
const CodedErrorFields = {
  code: Schema.optional(Schema.String),
  repair: Schema.optional(Schema.String),
} as const;

/** Domain entities that can be missing from the control plane. */
export const Entity = Schema.Literals([
  "project",
  "app",
  "environment",
  "deployment",
  "domain",
  "secret",
]);
export type Entity = typeof Entity.Type;

export class CloudNotFound extends Schema.TaggedError<
  CloudNotFound,
  { readonly brand: unique symbol }
>()(
  "CloudNotFound",
  {
    entity: Entity,
    id: Schema.String,
    message: Schema.String,
    ...CodedErrorFields,
  },
  { httpApiStatus: 404 },
) {}

export class CloudConflict extends Schema.TaggedError<
  CloudConflict,
  { readonly brand: unique symbol }
>()(
  "CloudConflict",
  {
    entity: Entity,
    field: Schema.String,
    value: Schema.String,
    message: Schema.String,
    ...CodedErrorFields,
  },
  { httpApiStatus: 409 },
) {}

export class CloudValidation extends Schema.TaggedError<
  CloudValidation,
  { readonly brand: unique symbol }
>()(
  "CloudValidation",
  {
    message: Schema.String,
    field: Schema.optional(Schema.String),
    ...CodedErrorFields,
  },
  { httpApiStatus: 400 },
) {}

export class PlanLimitExceeded extends Schema.TaggedError<
  PlanLimitExceeded,
  { readonly brand: unique symbol }
>()(
  "PlanLimitExceeded",
  {
    resource: Schema.String,
    limit: Schema.Int,
    current: Schema.Int,
    requested: Schema.Int,
    message: Schema.String,
    ...CodedErrorFields,
  },
  { httpApiStatus: 402 },
) {}

export class CloudStoreError extends Schema.TaggedError<
  CloudStoreError,
  { readonly brand: unique symbol }
>()(
  "CloudStoreError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    ...CodedErrorFields,
  },
  { httpApiStatus: 500 },
) {}

export class Unauthorized extends Schema.TaggedError<
  Unauthorized,
  { readonly brand: unique symbol }
>()(
  "Unauthorized",
  {
    message: Schema.String,
    ...CodedErrorFields,
  },
  { httpApiStatus: 401 },
) {}

export type CloudError =
  | CloudNotFound
  | CloudConflict
  | CloudValidation
  | PlanLimitExceeded
  | CloudStoreError;

/** Error schemas for HTTP endpoints. Keep the order stable for OpenAPI output. */
export const CloudErrorSchemas = [
  CloudNotFound,
  CloudConflict,
  CloudValidation,
  PlanLimitExceeded,
  CloudStoreError,
] as const;

export const cloudNotFound = (entity: Entity, id: string): CloudNotFound =>
  new CloudNotFound({
    entity,
    id,
    message: `${entity} ${id} was not found`,
    code: ErrorCodes.notFound,
    repair: `Create the ${entity} first, then retry.`,
  });

export const cloudConflict = (
  entity: Entity,
  field: string,
  value: string,
  message: string,
): CloudConflict =>
  new CloudConflict({
    entity,
    field,
    value,
    message,
    code: ErrorCodes.conflict,
    repair: "Choose a different value or update the existing record.",
  });

export const cloudValidation = (message: string, field?: string): CloudValidation =>
  new CloudValidation({
    message,
    code: ErrorCodes.invalid,
    repair: "Fix the request payload and retry.",
    ...(field === undefined ? {} : { field }),
  });

export const planLimitExceeded = (
  resource: string,
  limit: number,
  current: number,
  requested: number,
  message: string,
): PlanLimitExceeded =>
  new PlanLimitExceeded({
    resource,
    limit,
    current,
    requested,
    message,
    code: ErrorCodes.planLimit,
    repair: "Raise the project plan or wait for the next usage period.",
  });

export const cloudStoreError = (message: string, cause?: unknown): CloudStoreError =>
  new CloudStoreError({
    message,
    code: ErrorCodes.store,
    repair: "Check the store connection and retry.",
    ...(cause === undefined ? {} : { cause }),
  });

export const unauthorized = (message: string): Unauthorized =>
  new Unauthorized({
    message,
    code: ErrorCodes.unauthorized,
    repair: "Send a valid bearer token for this project.",
  });
