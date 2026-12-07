/**
 * dfx interaction helpers used by Arona's HTTP interaction adapter.
 *
 * This is a narrow facade: the platform package imports the helper from this
 * transport package so dfx never appears in its dependency graph.
 */
export * from "dfx/Helpers/interactions";
