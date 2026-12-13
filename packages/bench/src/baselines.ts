import type { BotNode } from "@arona/core";

/**
 * The implementations these benchmarks replaced.
 *
 * They live here, not in production, so `PERFORMANCE.md` numbers can be
 * reproduced on any machine: the suite runs the current path and the baseline
 * in one process, with the same fixture and seed.
 */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const baselineMix = (hash: number, text: string): number => {
  let next = hash;
  for (let index = 0; index < text.length; index += 1) {
    next ^= text.charCodeAt(index);
    next = Math.imul(next, FNV_PRIME);
  }
  return next >>> 0;
};

const baselineValue = (value: unknown): string => {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean" || kind === "bigint") {
    return `${kind}:${String(value)}`;
  }
  try {
    return `json:${JSON.stringify(value)}`;
  } catch {
    return `object:${String(value)}`;
  }
};

/** The fingerprint walk before the unrolled, index-based version. */
export const baselineFingerprint = (nodes: ReadonlyArray<BotNode>): string => {
  let hash = FNV_OFFSET;
  for (const node of nodes) {
    hash = baselineMix(hash, node.tag);
    hash = baselineMix(hash, node.id);
    hash = baselineMix(hash, node.text);
    hash = baselineMix(hash, node.explicitCustomId ?? "");
    hash = baselineMix(hash, node.customId ?? "");
    for (const name of Object.keys(node.attrs).sort()) {
      hash = baselineMix(hash, `a:${name}=${node.attrs[name] ?? ""}`);
    }
    for (const name of Object.keys(node.props).sort()) {
      hash = baselineMix(hash, `p:${name}=${baselineValue(node.props[name])}`);
    }
    hash = baselineMix(hash, "|");
  }
  return hash.toString(16).padStart(8, "0");
};

/** The walk before the explicit stack: one generator per node. */
export function* baselineDescendants(node: BotNode): Generator<BotNode> {
  yield node;
  for (const child of node.children) yield* baselineDescendants(child);
}

/** The pre-order list before the explicit stack. */
export const baselineNodes = (root: BotNode): ReadonlyArray<BotNode> => [
  ...baselineDescendants(root),
];

/** The text concatenation before the loop. */
export const baselineTextContent = (node: BotNode): string =>
  node.isText ? node.text : node.children.map(baselineTextContent).join("");

/**
 * One page over an unsorted id list, the way `listActive` used to work: filter
 * and sort every id on every call, then examine up to `limit` of them.
 */
export const baselinePage = (
  ids: ReadonlyArray<string>,
  cursor: string | undefined,
  limit: number,
): string | undefined => {
  const sorted = ids.filter((id) => cursor === undefined || id > cursor).sort();
  let examined = 0;
  let last: string | undefined;
  for (const id of sorted) {
    if (examined === limit) break;
    examined += 1;
    last = id;
  }
  return examined === limit ? last : undefined;
};
