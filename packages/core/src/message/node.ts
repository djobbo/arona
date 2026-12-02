import type { View } from "effect/ui";
import type { Renderer } from "effect/ui";

/**
 * A platform-neutral node in a rendered bot tree.
 *
 * Discord and Slack both use mutable trees that the renderer owns. Keeping the
 * shape here means both hosts share the same node semantics and the same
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
    return this.children.map((child) => child.textContent()).join("");
  }

  *descendants(): Generator<BotNode> {
    yield this;
    for (const child of this.children) yield* child.descendants();
  }
}

/** The prop or attribute a rendered node exposes under `name`. */
export const nodeValue = (node: BotNode, name: string): unknown =>
  node.props[name] ?? node.attrs[name];

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const mixText = (hash: number, text: string): number => {
  let next = hash;
  for (let index = 0; index < text.length; index += 1) {
    next ^= text.charCodeAt(index);
    next = Math.imul(next, FNV_PRIME);
  }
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
  for (const node of nodes) {
    hash = mixText(hash, node.tag);
    hash = mixText(hash, node.id);
    hash = mixText(hash, node.text);
    hash = mixText(hash, node.explicitCustomId ?? "");
    hash = mixText(hash, node.customId ?? "");
    for (const name of Object.keys(node.attrs).sort()) {
      hash = mixText(hash, `a:${name}=${node.attrs[name] ?? ""}`);
    }
    for (const name of Object.keys(node.props).sort()) {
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
