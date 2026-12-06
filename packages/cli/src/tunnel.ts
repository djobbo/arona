import { Deferred, Duration, Effect, FileSystem, Path, Stream, type Scope } from "effect";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process";
import { cliError, type CliError } from "./errors";
import { resolveBinary } from "./process";

/** A quick cloudflared tunnel the CLI owns. */
export interface Tunnel {
  readonly url: string;
  readonly stop: Effect.Effect<void>;
}

const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

/** Finds the first quick-tunnel URL in cloudflared's output. */
export const parseTunnelUrl = (output: string): string | undefined => TUNNEL_URL.exec(output)?.[0];

/**
 * Starts `cloudflared tunnel --url` for a local callback port.
 *
 * A platform that uses HTTP interactions (Discord's interaction endpoint, a
 * Slack events URL) needs a public URL. Gateway and Socket Mode bots do not,
 * so tunnelling stays opt-in.
 */
export const startTunnel = Effect.fnUntraced(function* (
  root: string,
  port: number,
): Effect.fn.Return<
  Tunnel,
  CliError,
  Scope.Scope | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const binary = yield* resolveBinary(root, "cloudflared");
  if (binary === undefined) {
    return yield* cliError(
      "cloudflared is not installed, so no public tunnel can start",
      new Error("cloudflared not found"),
      "Install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ then run `arona dev --tunnel` again.",
    );
  }

  const url = yield* Deferred.make<string>();
  const child = yield* ChildProcess.make(
    binary,
    ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
    { stdout: "pipe", stderr: "pipe" },
  ).pipe(
    Effect.mapError((cause) =>
      cliError(
        "cloudflared could not start",
        cause,
        "Check that cloudflared is installed and authenticated, or drop `--tunnel`.",
      ),
    ),
  );

  let buffer = "";
  yield* Stream.decodeText(child.all).pipe(
    Stream.runForEach((text) =>
      Effect.sync(() => {
        process.stderr.write(text);
        buffer += text;
        return parseTunnelUrl(buffer);
      }).pipe(
        Effect.andThen((found) =>
          found === undefined ? Effect.void : Deferred.succeed(url, found).pipe(Effect.asVoid),
        ),
      ),
    ),
    Effect.forkScoped,
  );

  const published = yield* Effect.race(
    Deferred.await(url),
    child.exitCode.pipe(
      Effect.flatMap((code) =>
        Effect.fail(
          cliError(
            "cloudflared exited before it published a tunnel URL",
            new Error(`cloudflared exited with ${code}`),
            "Check the cloudflared output, or drop `--tunnel` and expose the port yourself.",
          ),
        ),
      ),
    ),
  ).pipe(
    Effect.timeout(Duration.seconds(30)),
    Effect.mapError((cause) =>
      cliError(
        "cloudflared did not publish a tunnel URL within 30 seconds",
        cause,
        "Check the network and cloudflared login, then run `arona dev --tunnel` again.",
      ),
    ),
  );

  return {
    url: published,
    stop: child
      .kill({ killSignal: "SIGTERM", forceKillAfter: Duration.seconds(2) })
      .pipe(Effect.ignore),
  };
});
