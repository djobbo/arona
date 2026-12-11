import type { AnyComponent } from "@arona/core";
import { Effect, Predicate } from "effect";
import type { PlatformScene, PlaygroundDefinition, Scene } from "../descriptor";
import { PlaygroundErrorCode, playgroundError, type PlaygroundError } from "../errors";

const isLayer = (value: unknown): boolean =>
  Predicate.isObject(value) || typeof value === "function";

/**
 * Runtime-validated guard for an Effect UI component.
 *
 * A component is a value with a definition object; its internals are opaque
 * here, and `effect/ui` owns their shape. Everything the playground reads
 * (name, props schema, mount functions) lives on that object.
 */
const isComponent = (value: unknown): value is AnyComponent => {
  if (!Predicate.isObject(value) && typeof value !== "function") return false;
  return "definition" in value && Predicate.isObject(value.definition);
};

const isPlatformScene = (value: unknown): value is PlatformScene =>
  Predicate.isObject(value) &&
  isComponent(value["component"]) &&
  "props" in value &&
  (value["layer"] === undefined || isLayer(value["layer"]));

const isScene = (value: unknown): value is Scene =>
  Predicate.isObject(value) &&
  Predicate.isString(value["id"]) &&
  Predicate.isString(value["title"]) &&
  (value["description"] === undefined || Predicate.isString(value["description"])) &&
  (value["discord"] === undefined || isPlatformScene(value["discord"])) &&
  (value["slack"] === undefined || isPlatformScene(value["slack"]));

const isDefinition = (value: unknown): value is PlaygroundDefinition =>
  Predicate.isObject(value) &&
  (value["title"] === undefined || Predicate.isString(value["title"])) &&
  Array.isArray(value["scenarios"]) &&
  value["scenarios"].every(isScene);

/**
 * Reads the playground definition out of a loaded entry module.
 *
 * The default export is the documented shape; a named `playground` export is
 * accepted so a module can export components beside the definition.
 */
export const definitionFromModule = (
  module: Readonly<Record<string, unknown>>,
): Effect.Effect<PlaygroundDefinition, PlaygroundError> => {
  const exported = module["default"] ?? module["playground"];
  if (!Predicate.isObject(exported)) {
    return Effect.fail(
      playgroundError(
        "load",
        "The entry module has no playground definition",
        new Error("No default export"),
        {
          code: PlaygroundErrorCode.entry,
          repair: "Export definePlayground({ scenarios: [...] }) as the module's default export.",
        },
      ),
    );
  }
  if (!isDefinition(exported)) {
    return Effect.fail(
      playgroundError(
        "load",
        "The playground definition is not shaped like definePlayground({ scenarios })",
        new Error("Invalid definition"),
        {
          code: PlaygroundErrorCode.entry,
          repair:
            "Give each scene an id, a title, and a discord or slack entry with a component and props.",
        },
      ),
    );
  }
  return Effect.succeed(exported);
};
