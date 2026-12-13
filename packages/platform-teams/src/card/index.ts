/**
 * The typed Adaptive Cards surface.
 *
 * Schemas describe the wire payload; `serializeCard` turns one rendered Arona
 * tree into a card without depending on Teams transport code.
 */
export * from "./schema";
export * from "./serialize";
