import { Schema } from "effect";

/** The sensitivity classification attached to stored data. */
export const DataClass = Schema.Literals([
  "public",
  "internal",
  "confidential",
  "personal",
  "secret",
]);
export type DataClass = typeof DataClass.Type;
