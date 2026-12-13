import type { View } from "effect/ui";
import type { Renderer } from "effect/ui";

/**
 * A platform-neutral node in a rendered bot tree.
 *
 * Bot platforms use mutable trees that the renderer owns. Keeping the
 * shape here means every host shares the same node semantics and the same
 * interaction bookkeeping.
 */
export class BotNode {
  readonly tag: string;
  readonly isText: boolean;
  text = "";
  parent: BotNode | null = null;
  children: BotNode[] = [];
  attrs: Record<string, string> = {};
  props: Record<string, unknown> = {};
  handlers: Readonly<Record<string, View.Handler<unknown, any>>> = {};
  eventOptions: Readonly<Record<string, View.EventOptions>> = {};
  dispatch: Renderer.Dispatch | null = null;

  /** The host-generated id, used for default block/action ids. */
  id: string;
  /** The author's custom id, before Arona wraps it for a session. */
  explicitCustomId: string | null = null;
  /** The id the platform sends back on an interaction. */
  customId: string | null = null;
  /** A platform-specific modal already shown for this node. */
  modalShown = false;

  constructor(tag: string, id: string, isText = false) {
    this.tag = tag;
    this.id = id;
    this.isText = isText;
  }

  /** Rejects moves that would make the tree cyclic (a node inside itself). */
  #assertCanAdopt(node: BotNode): void {
    if (node === this) throw new Error(`Cannot insert <${node.tag}> inside itself`);
    let ancestor = this.parent;
    while (ancestor !== null) {
      if (ancestor === node) {
        throw new Error(`Cannot insert <${node.tag}> inside itself`);
      }
      ancestor = ancestor.parent;
    }
  }

  append(node: BotNode): void {
    this.#assertCanAdopt(node);
    node.detach();
    node.parent = this;
    this.children.push(node);
  }

  insertBefore(node: BotNode, anchor?: BotNode): void {
    this.#assertCanAdopt(node);
    node.detach();
    node.parent = this;
    if (!anchor) {
      this.children.push(node);
      return;
    }
    const index = this.children.indexOf(anchor);
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
  }

  detach(): void {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }

  remove(node: BotNode): void {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    // A stale parent must not detach a node that lives somewhere else.
    if (node.parent === this) node.parent = null;
  }

  /** The text of this node and its text children. */
  textContent(): string {
    if (this.isText) return this.text;
    let out = "";
    for (const child of this.children) out += child.textContent();
    return out;
  }

  /**
   * Every node below this one, in pre-order.
   *
   * The visit uses an explicit stack: one generator per node made a commit walk
   * allocate a generator chain as deep as the tree. Pushing children in reverse
   * keeps the same document order.
   */
  *descendants(): Generator<BotNode> {
    const stack: Array<BotNode> = [this];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node === undefined) continue;
      yield node;
      for (let index = node.children.length - 1; index >= 0; index--) {
        const child = node.children[index];
        if (child !== undefined) stack.push(child);
      }
    }
  }
}

/** The prop or attribute a rendered node exposes under `name`. */
export const nodeValue = (node: BotNode, name: string): unknown =>
  node.props[name] ?? node.attrs[name];

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const mixText = (hash: number, text: string): number => {
  let next = hash;
  const length = text.length;
  let index = 0;
  // Two characters per step: the hash is a serial multiply chain, and one
  // branch per character was the dominant cost on long ids and text.
  for (; index + 1 < length; index += 2) {
    next = Math.imul(next ^ text.charCodeAt(index), FNV_PRIME);
    next = Math.imul(next ^ text.charCodeAt(index + 1), FNV_PRIME);
  }
  if (index < length) next = Math.imul(next ^ text.charCodeAt(index), FNV_PRIME);
  return next >>> 0;
};

const stableValue = (value: unknown): string => {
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

/**
 * A deterministic structural fingerprint of one pre-order node list.
 *
 * The host already walks its tree once per commit for interaction ids and
 * routing. Hashing the same list here answers "did the visible tree change?"
 * without serializing the whole Component payload a second time. It covers a
 * superset of what the wire emits (every tag, text, id and prop), so a change
 * is never missed; an occasional extra send is acceptable.
 */
export const fingerprintNodes = (nodes: ReadonlyArray<BotNode>): string => {
  let hash = FNV_OFFSET;
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node === undefined) continue;
    hash = mixText(hash, node.tag);
    hash = mixText(hash, node.id);
    hash = mixText(hash, node.text);
    hash = mixText(hash, node.explicitCustomId ?? "");
    hash = mixText(hash, node.customId ?? "");
    // Pre-order alone cannot distinguish `row > [a], b` from `row > [a, b]`.
    // Child count plus pre-order uniquely determines the tree.
    hash = mixText(hash, `c:${node.children.length}`);
    const attrNames = Object.keys(node.attrs);
    if (attrNames.length > 1) attrNames.sort();
    for (let position = 0; position < attrNames.length; position++) {
      const name = attrNames[position];
      if (name === undefined) continue;
      hash = mixText(hash, `a:${name}=${node.attrs[name] ?? ""}`);
    }
    const propNames = Object.keys(node.props);
    if (propNames.length > 1) propNames.sort();
    for (let position = 0; position < propNames.length; position++) {
      const name = propNames[position];
      if (name === undefined) continue;
      hash = mixText(hash, `p:${name}=${stableValue(node.props[name])}`);
    }
    hash = mixText(hash, "|");
  }
  return hash.toString(16).padStart(8, "0");
};

/** A node value rendered as text; numbers and booleans are stringified. */
export const stringValue = (node: BotNode, name: string): string | undefined => {
  const found = nodeValue(node, name);
  if (typeof found === "string") return found;
  if (typeof found === "number" || typeof found === "boolean") return String(found);
  return undefined;
};

/** A node value as a finite number, or `undefined` for empty or invalid input. */
export const numberValue = (node: BotNode, name: string): number | undefined => {
  const found = nodeValue(node, name);
  if (found === undefined || found === null || found === "") return undefined;
  const parsed = Number(found);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/** A node value as a boolean; only the string `"false"` is falsy. */
export const booleanValue = (node: BotNode, name: string): boolean | undefined => {
  const found = nodeValue(node, name);
  if (found === undefined || found === null) return undefined;
  if (typeof found === "boolean") return found;
  return found !== "false";
};

/** A node value when it is an array. */
export const arrayValue = (node: BotNode, name: string): ReadonlyArray<unknown> | undefined => {
  const found = nodeValue(node, name);
  return Array.isArray(found) ? found : undefined;
};

/** A node array value filtered to its string entries. */
export const stringArrayValue = (node: BotNode, name: string): ReadonlyArray<string> | undefined =>
  arrayValue(node, name)?.filter((item): item is string => typeof item === "string");
