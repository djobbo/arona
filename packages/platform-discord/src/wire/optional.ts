/** Spreads `{ [key]: value }` only when `value` is defined, preserving exact optional types. */
export const optionalField = <Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [K in Key]?: Value } =>
  value === undefined ? {} : ({ [key]: value } as { [K in Key]?: Value });
