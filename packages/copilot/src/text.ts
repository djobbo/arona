/** Small deterministic string helpers shared by the mapper and migration. */

/** Splits an identifier into lower-case words on punctuation and camel humps. */
const words = (input: string): ReadonlyArray<string> =>
  input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0);

/** `rick-and-morty` or `rickAndMorty` becomes `RickAndMorty`. */
export const pascalCase = (input: string): string =>
  words(input)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

/** `rick-and-morty` becomes `rickAndMorty`. */
export const camelCase = (input: string): string => {
  const pascal = pascalCase(input);
  return pascal.length === 0 ? pascal : pascal.charAt(0).toLowerCase() + pascal.slice(1);
};

/** A lowercase identifier for custom ids and option values. */
export const slug = (input: string): string =>
  words(input)
    .map((word) => word.toLowerCase())
    .join("-");

/** A generated TypeScript string literal, including its quotes and escapes. */
export const quoted = (value: string): string => JSON.stringify(value);

/** `"...": ` for a generated object key, quoted only when it is not an identifier. */
export const key = (name: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : quoted(name);

/** `1, 2, 3` */
export const list = (items: ReadonlyArray<string>): string => items.join(", ");

/** Truncates text for a generated label without splitting a surrogate pair. */
export const clip = (value: string, limit: number): string =>
  value.length <= limit ? value : [...value].slice(0, limit).join("");
