import { Controllables } from "@arona/core";
import * as DevToolsHeadless from "@effect/ui-devtools/DevToolsHeadless";
import { Layer } from "effect";
import type * as MessageLog from "effect/ui/MessageLog";
import * as ControlHost from "./control.ts";

/** Where to send a bot's MessageLog. */
export interface Options {
  /** The DevTools server, `http://127.0.0.1:4774` by default. */
  readonly server?: string | undefined;
  /** The host a session reports, `"server"` for an Arona bot. */
  readonly host?: MessageLog.WireHost | undefined;
  /** The entries kept for replay, 1,000 by default. */
  readonly size?: number | undefined;
  /** The largest Model or message sent, in bytes. */
  readonly maxEntryBytes?: number | undefined;
}

/** Streams a bot's MessageLog to a DevTools server and controls its roots. */
export const layer = (options: Options = {}): Layer.Layer<Controllables> =>
  Layer.mergeAll(
    DevToolsHeadless.layer({
      server: options.server,
      host: options.host ?? "server",
      size: options.size,
      maxEntryBytes: options.maxEntryBytes,
    }),
    ControlHost.layer({
      server: options.server ?? "http://127.0.0.1:4774",
    }),
  );

/**
 * `layer` when `NODE_ENV` is `development` and `ARONA_DEVTOOLS_URL` is set.
 *
 * Production and tests get `Layer.empty`, so the log stays the no-op default.
 */
export const layerFromEnv = (env: NodeJS.ProcessEnv = process.env): Layer.Layer<Controllables> =>
  env.NODE_ENV === "development" && env.ARONA_DEVTOOLS_URL !== undefined
    ? layer({ server: env.ARONA_DEVTOOLS_URL })
    : Layer.succeed(Controllables, { register: () => () => {} });
