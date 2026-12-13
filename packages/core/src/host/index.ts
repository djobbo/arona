// fallow-ignore-file unused-class-member -- renderer host contract called by effect/ui
import type { Renderer, View } from "effect/ui";
import { Duration, Effect, Latch } from "effect";
import { SecureRandom } from "effect/crypto";
import { BotNode } from "../message/node";
import { InteractionIndex } from "../message/interaction-index";
import { encodeInteractionId, interactionIdError } from "../session";

export * from "./layer";

/** The session an Arona host stamps onto its generated interaction ids. */
export interface HostSession {
  readonly id: string;
  readonly version: number;
}

export interface BotHostOptions {
  /** The vocabulary name this host renders. */
  readonly name: string;
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string;
  /** Tags that receive a generated interaction id when they are created. */
  readonly interactiveTags?: ReadonlySet<string>;
  /**
   * The platform's maximum interaction id length, when it has one.
   *
   * The limit lives in the platform package, not core: platforms may differ.
   */
  readonly maxInteractionIdLength?: number | undefined;
}

/**
 * Shared host operations for node-based bot platforms.
 *
 * The renderer only needs node mutation, events and a commit boundary. Each
 * platform supplies a commit implementation that serializes its tree.
 */
export class BotHost implements Renderer.Host<BotNode> {
  readonly container: BotNode;
  readonly elements: ReadonlyArray<string>;
  readonly controlled: ReadonlySet<string> = new Set();
  readonly runsMounts = true;
  /** The platform this host serializes for. */
  readonly platform: string;

  protected readonly prefix: string;
  readonly #interactiveTags: ReadonlySet<string>;
  readonly #maxInteractionIdLength: number | undefined;
  #counter = 0;
  #session: HostSession | null = null;
  #commits = 0;
  #commitLatch = Latch.makeUnsafe(false);
  readonly #interactionIndex = new InteractionIndex<BotNode>();

  /** How many commits this host has completed. */
  get commits(): number {
    return this.#commits;
  }

  constructor(options: BotHostOptions) {
    this.platform = options.name;
    this.prefix = options.prefix ?? SecureRandom.uuidV4Unsafe().slice(0, 8);
    this.elements = [options.name];
    this.container = new BotNode("#root", `${this.prefix}-root`);
    this.#interactiveTags = options.interactiveTags ?? new Set();
    this.#maxInteractionIdLength = options.maxInteractionIdLength;
  }

  protected nextId(): string {
    return `${this.prefix}-${++this.#counter}`;
  }

  /** The session whose id and version are stamped onto interaction ids. */
  get session(): HostSession | null {
    return this.#session;
  }

  /** Binds the host to a resumable message session. */
  setSession(session: HostSession | null): void {
    this.#session = session;
  }

  /** Advances the version used by the next commit. */
  setSessionVersion(version: number): void {
    if (this.#session !== null) this.#session = { ...this.#session, version };
  }

  /**
   * Assigns every interactive node its platform-facing custom id.
   *
   * Without a session the id keeps the old host-generated value. With one,
   * auto ids are document-order ordinals and explicit ids keep the author's
   * text as the key, both wrapped with the session and its current version.
   * A restored tree therefore produces the same ids as the state it shows.
   *
   * Returns a message when an id exceeds the platform limit. Callers surface
   * that message as a target failure instead of throwing from the renderer.
   */
  prepareInteractionIds(nodes: ReadonlyArray<BotNode> = this.nodes()): string | undefined {
    let ordinal = 0;
    const keys = new Set<string>();
    for (const node of nodes) {
      if (!this.#interactiveTags.has(node.tag)) continue;
      const explicit = node.explicitCustomId;
      if (this.#session === null) {
        const customId = explicit ?? node.id;
        const limit = this.#maxInteractionIdLength;
        if (limit !== undefined && customId.length > limit) {
          return `Interaction id for <${node.tag}> is ${customId.length} characters; the limit is ${limit}`;
        }
        if (keys.has(customId)) {
          return `Duplicate interaction id "${customId}"`;
        }
        keys.add(customId);
        node.customId = customId;
        continue;
      }
      if (explicit !== null && /^a\d+$/.test(explicit)) {
        return `Explicit interaction id "${explicit}" uses the reserved auto-key namespace`;
      }
      const key = explicit ?? `a${ordinal++}`;
      if (keys.has(key)) {
        return `Duplicate interaction key "${key}"`;
      }
      keys.add(key);
      const problem = interactionIdError(this.#session.id, this.#session.version, key);
      if (problem !== undefined) return problem;
      const customId = encodeInteractionId(this.#session.id, this.#session.version, key);
      const limit = this.#maxInteractionIdLength;
      if (limit !== undefined && customId.length > limit) {
        return `Interaction id for <${node.tag}> is ${customId.length} characters; the limit is ${limit}`;
      }
      node.customId = customId;
    }
    return undefined;
  }

  /** Interaction ids the current tree routes. */
  interactionIds(): ReadonlyArray<string> {
    return this.#interactionIndex.ids();
  }

  /** Installs the client's reindex listener and publishes the current ids. */
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#interactionIndex.setListener(listener);
  }

  /** Whether the current tree routes this id. */
  handles(id: string): boolean {
    return this.#interactionIndex.handles(id);
  }

  /** Resolves the node currently indexed under this id. */
  protected interactionNode(id: string): BotNode | undefined {
    return this.#interactionIndex.get(id);
  }

  /** Replaces the routed table and publishes it once. */
  protected replaceInteractionIndex(entries: Iterable<readonly [string, BotNode]>): void {
    this.#interactionIndex.replace(entries);
  }

  /** Publishes the current table without replacing it. */
  protected notifyInteractionIndex(): void {
    this.#interactionIndex.notify();
  }

  /**
   * Marks every interactive node disabled, so a painted copy shows the
   * state without offering controls that cannot route to a live root.
   */
  freeze(nodes: ReadonlyArray<BotNode> = this.nodes()): void {
    for (const node of nodes) {
      if (this.#interactiveTags.has(node.tag)) {
        node.props = { ...node.props, disabled: true };
      }
    }
  }

  /**
   * Marks a commit complete and wakes everyone waiting for the next one.
   * Platform hosts call this once they have serialized their tree.
   */
  protected recordCommit(): void {
    this.#commits++;
    const latch = this.#commitLatch;
    this.#commitLatch = Latch.makeUnsafe(false);
    Latch.openUnsafe(latch);
  }

  /** Waits until a commit after `after` has run, or the timeout elapses. */
  waitForCommit(after: number, timeoutMs = 100): Effect.Effect<void> {
    return Effect.suspend(() =>
      this.#commits > after
        ? Effect.void
        : Latch.await(this.#commitLatch).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(timeoutMs),
              orElse: () => Effect.void,
            }),
          ),
    );
  }

  /**
   * Every node in document order.
   *
   * Hosts walk the tree several times per commit (ids, routing, serialization).
   * Taking one list and passing it to the other steps keeps those walks in
   * sync and avoids re-traversing the whole tree for each concern.
   */
  nodes(): ReadonlyArray<BotNode> {
    return [...this.container.descendants()];
  }

  createElement(tag: string): BotNode {
    return new BotNode(tag, this.nextId());
  }

  createText(text: string): BotNode {
    const node = new BotNode("#text", this.nextId(), true);
    node.text = text;
    return node;
  }

  createContainer(): BotNode {
    return new BotNode("#container", this.nextId());
  }

  setText(node: BotNode, text: string): void {
    node.text = text;
  }

  setAttr(node: BotNode, name: string, value: string | undefined, _previous?: string): void {
    if (value === undefined) {
      delete node.attrs[name];
      if (name === "customId") {
        node.explicitCustomId = null;
        node.customId = null;
      }
      return;
    }
    node.attrs[name] = value;
    if (name === "customId") {
      node.explicitCustomId = value;
      node.customId = value;
    }
  }

  setProp(node: BotNode, name: string, value: unknown): void {
    if (value === undefined) {
      delete node.props[name];
      if (name === "customId") {
        node.explicitCustomId = null;
        node.customId = null;
      }
      return;
    }
    node.props[name] = value;
    if (name === "customId" && typeof value === "string") {
      node.explicitCustomId = value;
      node.customId = value;
    }
  }

  insertBefore(parent: BotNode, node: BotNode, ref: BotNode | undefined): void {
    parent.insertBefore(node, ref);
  }

  remove(node: BotNode): void {
    node.detach();
  }

  parentOf(node: BotNode): BotNode | undefined {
    return node.parent ?? undefined;
  }

  nextOf(node: BotNode): BotNode | undefined {
    const parent = node.parent;
    if (!parent) return undefined;
    const index = parent.children.indexOf(node);
    return parent.children[index + 1];
  }

  setEvents(
    node: BotNode,
    handlers: Readonly<Record<string, View.Handler<unknown, any>>>,
    dispatch: Renderer.Dispatch,
    options: Readonly<Record<string, View.EventOptions>>,
  ): void {
    node.handlers = handlers;
    node.dispatch = dispatch;
    node.eventOptions = options;
  }
}
