/**
 * Effect-native Slack transport.
 *
 * `SocketModeClient` owns the WebSocket envelope loop; `SlackWebApi` owns the
 * form-encoded Web API calls; `createSlackHttpHandler` covers Events API and
 * Interactivity for HTTP deployments. None of it depends on Bolt or
 * `@slack/web-api`.
 */
export * from "./errors";
export * from "./types";
export * from "./web-api";
export * from "./socket-mode";
export * from "./http";
export * from "./transport";
