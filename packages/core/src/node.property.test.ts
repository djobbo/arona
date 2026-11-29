import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { BotNode } from "./node";

type Op =
  | { readonly k: "append"; readonly parent: number; readonly child: number }
  | {
      readonly k: "insert";
      readonly parent: number;
      readonly child: number;
      readonly anchor: number;
    }
  | { readonly k: "remove"; readonly parent: number; readonly child: number }
  | { readonly k: "detach"; readonly child: number }
  | { readonly k: "text"; readonly node: number; readonly value: string };

const index = fc.nat({ max: 6 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ k: fc.constant("append" as const), parent: index, child: index }),
  fc.record({
    k: fc.constant("insert" as const),
    parent: index,
    child: index,
    anchor: fc.integer({ min: -1, max: 6 }),
  }),
  fc.record({ k: fc.constant("remove" as const), parent: index, child: index }),
  fc.record({ k: fc.constant("detach" as const), child: index }),
  fc.record({ k: fc.constant("text" as const), node: index, value: fc.string() }),
);

const structuralCheck = (root: BotNode, pool: ReadonlyArray<BotNode>): void => {
  const seen = new Set<BotNode>();
  const visit = (node: BotNode): void => {
    expect(seen.has(node)).toBe(false);
    seen.add(node);
    for (const child of node.children) {
      expect(child.parent).toBe(node);
      expect(node.children.filter((candidate) => candidate === child)).toHaveLength(1);
      visit(child);
    }
  };
  visit(root);

  for (const node of pool) {
    if (node.parent === null) {
      expect(node.children.includes(node)).toBe(false);
      continue;
    }
    expect(node.parent.children.includes(node)).toBe(true);
    // A detached subtree is allowed, but walking up must reach a root
    // without revisiting a node (which would be a cycle).
    const walked = new Set<BotNode>();
    let cursor: BotNode | null = node;
    while (cursor !== null) {
      expect(walked.has(cursor)).toBe(false);
      walked.add(cursor);
      cursor = cursor.parent;
    }
  }
};

describe("bot node tree invariants", () => {
  it("stays acyclic and consistent under arbitrary edits", () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 60 }), (ops) => {
        const root = new BotNode("#root", "root");
        const pool: BotNode[] = [root];
        for (let i = 1; i < 7; i++) {
          const node = new BotNode(i % 2 === 0 ? "#text" : "container", `n${i}`, i % 2 === 0);
          if (node.isText) node.text = `t${i}`;
          pool.push(node);
        }

        for (const op of ops) {
          try {
            switch (op.k) {
              case "append":
                pool[op.parent]?.append(pool[op.child] as BotNode);
                break;
              case "insert": {
                const anchor = op.anchor < 0 ? undefined : pool[op.anchor];
                pool[op.parent]?.insertBefore(pool[op.child] as BotNode, anchor);
                break;
              }
              case "remove":
                pool[op.parent]?.remove(pool[op.child] as BotNode);
                break;
              case "detach":
                pool[op.child]?.detach();
                break;
              case "text": {
                const node = pool[op.node];
                if (node?.isText) node.text = op.value;
                break;
              }
            }
          } catch {
            // Cycle-creating moves are rejected; the tree must stay intact.
          }
          structuralCheck(root, pool);
        }
      }),
      { numRuns: 200, endOnFailure: true },
    );
  });

  it("rejects a node being inserted inside itself", () => {
    const root = new BotNode("#root", "root");
    const child = new BotNode("container", "child");
    root.append(child);
    expect(() => child.append(root)).toThrow("inside itself");
    expect(() => root.append(root)).toThrow("inside itself");
  });

  it("keeps textContent equal to the flattened text", () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 20 }), (values) => {
        const root = new BotNode("#root", "root");
        let container = root;
        for (const [i, value] of values.entries()) {
          const node = new BotNode("#text", `t${i}`, true);
          node.text = value;
          container.append(node);
          if (i % 3 === 2) {
            const next = new BotNode("container", `c${i}`);
            container.append(next);
            container = next;
          }
        }
        expect(root.textContent()).toBe(values.join(""));
      }),
    );
  });
});
