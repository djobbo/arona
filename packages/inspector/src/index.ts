/**
 * `@arona/inspector` is the production debugging surface for Arona chat UIs.
 *
 * Record structured events into a bounded in-memory store, query and page them
 * by session, component, platform, error code or time window, evaluate alert
 * rules, and serve a JSON API plus a plain HTML dashboard. Secrets are redacted
 * before events reach the store.
 */
export * from "./schema";
export * from "./redaction";
export * from "./store";
export * from "./alerts";
export * from "./telemetry";
export * from "./http";
export { dashboardCss, dashboardHtml, dashboardJs } from "./dashboard";

import { memoryLayer, makeMemoryStore, InspectorStore } from "./store";
import {
  deliver,
  evaluateAndNotify,
  evaluateRules,
  makeNotifier,
  noopNotifier,
  notifierLayerNoop,
} from "./alerts";
import { routes } from "./http";
import { observe } from "./telemetry";

/** The package's main entry points, grouped for discoverable imports. */
export const Inspector = {
  InspectorStore,
  makeMemoryStore,
  memoryLayer,
  routes,
  observe,
  evaluateRules,
  evaluateAndNotify,
  deliver,
  makeNotifier,
  noopNotifier,
  notifierLayerNoop,
} as const;
