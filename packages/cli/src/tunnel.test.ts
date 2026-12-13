import { describe, expect, it } from "vite-plus/test";
import { parseTunnelUrl } from "./tunnel";

describe("parseTunnelUrl", () => {
  it("finds the quick tunnel URL in cloudflared output", () => {
    const output = [
      "2026-12-06T10:00:00Z INF Requesting new quick Tunnel",
      "2026-12-06T10:00:01Z INF |  https://quiet-forest-1234.trycloudflare.com  |",
    ].join("\n");

    expect(parseTunnelUrl(output)).toBe("https://quiet-forest-1234.trycloudflare.com");
  });

  it("returns undefined before the URL is printed", () => {
    expect(parseTunnelUrl("starting tunnel")).toBeUndefined();
  });
});
