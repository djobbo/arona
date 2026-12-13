/**
 * The routing table shared by every platform host.
 *
 * A host renders one tree and publishes the ids of its interactive nodes. The
 * client uses the same table to find the owning node for an incoming action.
 * Keeping the map, its listener and the notification rule in one place means a
 * host cannot accidentally publish a different set than it routes.
 */
export class InteractionIndex<Node> {
  readonly #nodes = new Map<string, Node>();
  #listener: ((ids: ReadonlyArray<string>) => void) | undefined;

  /** Replaces the table and notifies the listener once. */
  replace(entries: Iterable<readonly [string, Node]>): void {
    this.#nodes.clear();
    for (const [id, node] of entries) this.#nodes.set(id, node);
    this.#notify();
  }

  set(id: string, node: Node): void {
    this.#nodes.set(id, node);
  }

  get(id: string): Node | undefined {
    return this.#nodes.get(id);
  }

  /** Whether this table routes the id. */
  handles(id: string): boolean {
    return this.#nodes.has(id);
  }

  /** The routed ids, in insertion order. */
  ids(): ReadonlyArray<string> {
    return [...this.#nodes.keys()];
  }

  /**
   * Installs the client's reindex callback and publishes the current ids.
   *
   * Passing a listener replaces the previous one, so a host that is removed
   * cannot keep publishing through an old closure.
   */
  setListener(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#listener = listener;
    this.#notify();
  }

  clearListener(): void {
    this.#listener = undefined;
  }

  /** Publishes the current ids to the installed listener, if any. */
  notify(): void {
    this.#notify();
  }

  #notify(): void {
    this.#listener?.(this.ids());
  }
}
