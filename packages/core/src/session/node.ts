import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Layer } from "effect";
import { layerFile, MessageSessionStore, type SessionStoreError } from "./index";

const nodeFileSystem = Layer.merge(NodeFileSystem.layer, NodePath.layer);

/**
 * The JSON-file session store backed by Node's file system.
 *
 * This module is the only Node-specific entrypoint for sessions; the main
 * `@arona/core` entry depends on the portable Effect `FileSystem` and `Path`
 * services instead, so Workers never pull in `node:fs`.
 */
export const layerFileNode = (
  directory: string,
  options: { readonly clock?: (() => number) | undefined } = {},
): Layer.Layer<MessageSessionStore, SessionStoreError> =>
  layerFile(directory, options).pipe(Layer.provide(nodeFileSystem));

export { MessageSessionStore };
