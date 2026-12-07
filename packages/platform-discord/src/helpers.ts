/**
 * dfx interaction helpers used by Arona's HTTP interaction adapter.
 *
 * This is a narrow facade: the adapter imports the helper from the platform
 * package so dfx never appears in the adapter's dependency graph.
 */
export * from "dfx/Helpers/interactions";
