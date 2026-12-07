import { NodeFileSystem, NodePath, NodeSocket } from "@effect/platform-node";
import { Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { FileStore as FileStoreBase, MessageSessionStore, type SessionStoreError } from "./index";

const nodeFileSystem = Layer.merge(NodeFileSystem.layer, NodePath.layer);

/** The Node services every long-lived Arona adapter needs. */
export const nodeRuntime = Layer.merge(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer);

export const FileStore = {
  ...FileStoreBase,
  /**
   * The JSON-file session store backed by Node's file system.
   *
   * This module is the only Node-specific entrypoint for sessions; the main
   * `@arona/core` entry depends on the portable Effect `FileSystem` and `Path`
   * services instead, so Workers never pull in `node:fs`.
   */
  layerNode: (
    directory: string,
    options: { readonly clock?: (() => number) | undefined } = {},
  ): Layer.Layer<MessageSessionStore, SessionStoreError> =>
    FileStoreBase.layer(directory, options).pipe(Layer.provide(nodeFileSystem)),
} as const;

export { MessageSessionStore };
