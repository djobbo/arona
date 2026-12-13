// traits-ignore-file effect-native-apis-only: Vite's Connect middleware is a Node request/response API and its SSR loader returns Promises; this file is the one adapter that projects those boundaries into Effect.
import { Effect } from "effect";
import { HttpRouter } from "effect/http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { EngineShape } from "../engine";
import { PlaygroundErrorCode, playgroundError, type PlaygroundError } from "../errors";
import { apiRoutes } from "./api";

interface WebHandler {
  readonly handler: (request: Request) => Promise<Response>;
  readonly ready: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

/** The `/api` bridge between Vite's Connect stack and the Effect router. */
export interface ApiBridge {
  readonly plugin: Plugin;
  readonly setEngine: (engine: EngineShape) => void;
  readonly ready: Effect.Effect<void, PlaygroundError>;
  readonly dispose: Effect.Effect<void>;
}

const bodyOf = (request: IncomingMessage) =>
  new globalThis.Promise<string>((resolve, reject) => {
    const chunks: Array<Uint8Array> = [];
    request.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", (cause: Error) => {
      reject(cause);
    });
  });

const writeResponse = (response: ServerResponse, web: Response): void => {
  response.statusCode = web.status;
  web.headers.forEach((value, name) => {
    response.setHeader(name, value);
  });
  void web.arrayBuffer().then((body) => {
    response.end(Buffer.from(body));
  });
};

const fail = (response: ServerResponse, status: number, message: string): void => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ error: { code: PlaygroundErrorCode.server, message } }));
};

const serve = (
  handler: WebHandler["handler"],
  request: IncomingMessage,
  response: ServerResponse,
): void => {
  void bodyOf(request)
    .then((body) => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(name, item);
        } else if (value !== undefined) {
          headers.set(name, value);
        }
      }
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
      const method = request.method ?? "GET";
      const init: RequestInit = {
        method,
        headers,
        ...(method === "GET" || method === "HEAD" ? {} : { body }),
      };
      return handler(new Request(url, init));
    })
    .then((web) => {
      writeResponse(response, web);
    })
    .catch((cause: unknown) => {
      fail(response, 500, cause instanceof Error ? cause.message : "The playground request failed");
    });
};

/**
 * Creates the `/api` middleware and the lazily built Effect web handler.
 *
 * The Vite plugin must exist before the entry module is loaded, so the engine
 * is attached afterwards; requests that arrive before it is ready get a 503
 * instead of an empty render.
 */
export const createApiBridge = (): ApiBridge => {
  let engine: EngineShape | undefined;
  let app: WebHandler | undefined;

  const current = (): WebHandler | undefined => {
    if (engine === undefined) return undefined;
    app ??= HttpRouter.toWebHandler(apiRoutes(engine), { disableLogger: true });
    return app;
  };

  const plugin: Plugin = {
    name: "arona-playground",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/api")) {
          next();
          return;
        }
        const handler = current();
        if (handler === undefined) {
          fail(response, 503, "The playground is still loading its entry module");
          return;
        }
        serve(handler.handler, request, response);
      });
    },
  };

  return {
    plugin,
    setEngine: (value) => {
      engine = value;
      app = undefined;
    },
    ready: Effect.suspend(() => {
      const handler = current();
      if (handler === undefined) return Effect.void;
      return Effect.tryPromise({
        try: () => handler.ready(),
        catch: (cause) =>
          playgroundError("serve", "The playground API could not start", cause, {
            code: PlaygroundErrorCode.server,
          }),
      });
    }),
    dispose: Effect.suspend(() => {
      const handler = app;
      if (handler === undefined) return Effect.void;
      return Effect.tryPromise({
        try: () => handler.dispose(),
        catch: (cause) =>
          playgroundError("serve", "The playground API could not stop", cause, {
            code: PlaygroundErrorCode.server,
          }),
      }).pipe(Effect.ignore);
    }),
  };
};
