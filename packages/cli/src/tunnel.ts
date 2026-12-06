import { spawn } from "child_process";
import { Effect } from "effect";
import { attempt, cliError, type CliError } from "./errors";
import { resolveBinary } from "./process";

/** A quick cloudflared tunnel the CLI owns. */
export interface Tunnel {
  readonly url: string;
  stop(): void;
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
export const startTunnel = (
  root: string,
  port: number,
  timeoutMs = 30_000,
): Effect.Effect<Tunnel, CliError> => {
  const binary = resolveBinary(root, "cloudflared");
  if (binary === undefined) {
    return Effect.fail(
      cliError(
        "cloudflared is not installed, so no public tunnel can start",
        new Error("cloudflared not found"),
        "Install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ then run `arona dev --tunnel` again.",
      ),
    );
  }

  return attempt(
    "cloudflared exited before it published a tunnel URL",
    () =>
      new Promise<Tunnel>((resolve, reject) => {
        const child = spawn(
          binary,
          ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        let output = "";
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill("SIGTERM");
          reject(new Error(`cloudflared did not print a URL within ${timeoutMs}ms`));
        }, timeoutMs);

        const scan = (chunk: Buffer): void => {
          const text = chunk.toString();
          output += text;
          process.stderr.write(text);
          const url = parseTunnelUrl(output);
          if (url === undefined || settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            url,
            stop: () => {
              if (child.exitCode !== null || child.signalCode !== null) return;
              try {
                child.kill("SIGTERM");
              } catch {
                // Already gone.
              }
            },
          });
        };

        child.stdout?.on("data", scan);
        child.stderr?.on("data", scan);
        child.once("error", (cause) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(cause);
        });
        child.once("exit", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited with code ${code ?? "unknown"}`));
        });
      }),
    "Check that cloudflared is authenticated, or drop `--tunnel` and expose the port yourself.",
  );
};
