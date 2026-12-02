import { Data } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { BotNode, fingerprintNodes } from "./node";

type Op = Data.TaggedEnum<{
  append: { readonly parent: number; readonly child: number };
  insert: { readonly parent: number; readonly child: number; readonly anchor: number };
  remove: { readonly parent: number; readonly child: number };
  detach: { readonly child: number };
  text: { readonly node: number; readonly value: string };
}>;

const Op = Data.taggedEnum<Op>();

const index = fc.nat({ max: 6 });
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ parent: index, child: index }).map(Op.append),
  fc
    .record({
      parent: index,
      child: index,
      anchor: fc.integer({ min: -1, max: 6 }),
    })
    .map(Op.insert),
  fc.record({ parent: index, child: index }).map(Op.remove),
  fc.record({ child: index }).map(Op.detach),
  fc.record({ node: index, value: fc.string() }).map(Op.text),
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
            Op.$match(op, {
              append: (op) => {
                pool[op.parent]?.append(pool[op.child] as BotNode);
              },
              insert: (op) => {
                const anchor = op.anchor < 0 ? undefined : pool[op.anchor];
                pool[op.parent]?.insertBefore(pool[op.child] as BotNode, anchor);
              },
              remove: (op) => {
                pool[op.parent]?.remove(pool[op.child] as BotNode);
              },
              detach: (op) => {
                pool[op.child]?.detach();
              },
              text: (op) => {
                const node = pool[op.node];
                if (node?.isText) node.text = op.value;
              },
            });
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

describe("tree fingerprint", () => {
  const tree = () => {
    const root = new BotNode("#root", "root");
    const text = new BotNode("#text", "t1", true);
    text.text = "hello";
    const button = new BotNode("button", "b1");
    button.props = { label: "Press", style: "Primary" };
    button.customId = "press";
    root.append(text);
    root.append(button);
    return { root, text, button };
  };

  it("is stable for the same tree", () => {
    const first = tree();
    const second = tree();
    expect(fingerprintNodes([...first.root.descendants()])).toBe(
      fingerprintNodes([...second.root.descendants()]),
    );
  });

  it("changes when text, props, custom ids or order change", () => {
    const base = tree();
    const initial = fingerprintNodes([...base.root.descendants()]);

    const text = tree();
    text.text.text = "goodbye";
    expect(fingerprintNodes([...text.root.descendants()])).not.toBe(initial);

    const props = tree();
    props.button.props = { label: "Stop", style: "Primary" };
    expect(fingerprintNodes([...props.root.descendants()])).not.toBe(initial);

    const customId = tree();
    customId.button.customId = "stop";
    expect(fingerprintNodes([...customId.root.descendants()])).not.toBe(initial);

    const order = tree();
    order.root.append(order.root.children.shift()!);
    expect(fingerprintNodes([...order.root.descendants()])).not.toBe(initial);
  });

  it("ignores property key order", () => {
    const first = tree();
    first.button.props = { label: "Press", style: "Primary" };
    const second = tree();
    second.button.props = { style: "Primary", label: "Press" };
    expect(fingerprintNodes([...first.root.descendants()])).toBe(
      fingerprintNodes([...second.root.descendants()]),
    );
  });
});
