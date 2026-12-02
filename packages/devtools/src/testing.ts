import { createServer } from "node:net";
import { Effect, Schema } from "effect";

/** A DevTools test helper could not complete. */
export class TestError extends Schema.TaggedError<TestError, { readonly brand: unique symbol }>()(
  "TestError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

const testError = (message: string, cause?: unknown): TestError =>
  new TestError({ message, cause });

/** Acquires a free loopback port with Effect resource handling. */
export const freePort: Effect.Effect<number, TestError> = Effect.callback<number, TestError>(
  (resume) => {
    const server = createServer();
    const stop = () => {
      server.removeAllListeners();
    };
    server.once("error", (cause) => {
      stop();
      resume(Effect.fail(testError("The test server failed", cause)));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        resume(Effect.fail(testError("The test server did not report a port")));
        return;
      }
      server.close(() => {
        stop();
        resume(Effect.succeed(address.port));
      });
    });
    return Effect.sync(stop);
  },
);

/** Opens a WebSocket and resolves once it is ready. */
export const openWebSocket = (url: string): Effect.Effect<WebSocket, TestError> =>
  Effect.callback<WebSocket, TestError>((resume) => {
    const socket = new WebSocket(url);
    const opened = () => {
      socket.removeEventListener("error", failed);
      resume(Effect.succeed(socket));
    };
    const failed = () => {
      socket.removeEventListener("open", opened);
      resume(Effect.fail(testError("The test WebSocket failed")));
    };
    socket.addEventListener("open", opened, { once: true });
    socket.addEventListener("error", failed, { once: true });
    return Effect.sync(() => {
      socket.removeEventListener("open", opened);
      socket.removeEventListener("error", failed);
      if (socket.readyState === WebSocket.CONNECTING) socket.close();
    });
  });

/** POSTs a JSON body to the DevTools server and decodes the JSON reply. */
export const post = (server: string, body: unknown): Effect.Effect<unknown, TestError> =>
  Effect.tryPromise({
    try: () =>
      fetch(server + "/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then((response) => response.json()),
    catch: (cause) => testError("The DevTools server did not answer", cause),
  });

/** Waits until `check` is true, bounded by a timeout. */
export const until = (check: () => boolean): Effect.Effect<void> =>
  Effect.suspend(function loop(): Effect.Effect<void> {
    return check() ? Effect.void : Effect.andThen(Effect.sleep("10 millis"), Effect.suspend(loop));
  }).pipe(
    Effect.timeoutOrElse({
      duration: "3 seconds",
      orElse: () => Effect.die(testError("The test condition did not settle")),
    }),
  );

/** Decodes an unknown JSON reply with a schema, failing the test on mismatch. */
export const json = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown,
): Effect.Effect<S["Type"]> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => testError(cause.message, cause)),
    Effect.orDie,
  );
