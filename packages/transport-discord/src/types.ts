/**
 * Discord wire types.
 *
 * dfx generates these from `discord-api-types`. Keeping the re-export here means
 * Arona's platform packages depend on this transport package, not on dfx directly, so the
 * transport can be replaced or forked without touching the renderer.
 */
export * from "dfx/types";
