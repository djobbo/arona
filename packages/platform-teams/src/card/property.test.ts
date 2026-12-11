import { BotNode } from "@arona/core";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { serializeCard } from "./serialize";
import { actionIdsOf } from "../testing/cards";

const word = fc.integer({ min: 1, max: 999 }).map((value) => `w${value}`);

const specArb = fc.record({
  texts: fc.array(word, { maxLength: 4 }),
  actions: fc.array(
    fc.record({ id: word, title: word }),
    { maxLength: 3 },
  ),
});

type Spec = typeof specArb extends fc.Arbitrary<infer A> ? A : never;

const textNode = (value: string): BotNode => {
  const leaf = new BotNode("#text", `text-${value}`, true);
  leaf.text = value;
  return leaf;
};

const build = (spec: Spec, prefix: ReadonlyArray<string> = []): BotNode => {
  const root = new BotNode("#root", "root");
  const card = new BotNode("card", "card");
  for (const value of prefix) {
    const text = new BotNode("text", `prefix-${value}`);
    text.append(textNode(value));
    card.append(text);
  }
  for (const value of spec.texts) {
    const text = new BotNode("text", `text-${value}`);
    text.append(textNode(value));
    card.append(text);
  }
  if (spec.actions.length > 0) {
    const actions = new BotNode("actions", "actions");
    for (const action of spec.actions) {
      const submit = new BotNode("submit", `submit-${action.id}`);
      submit.customId = action.id;
      submit.append(textNode(action.title));
      actions.append(submit);
    }
    card.append(actions);
  }
  root.append(card);
  return root;
};

describe("card identity", () => {
  it("is stable for the same tree and keeps action ids when text moves", () => {
    fc.assert(
      fc.property(specArb, (spec) => {
        const first = serializeCard(build(spec));
        const second = serializeCard(build(spec));
        expect(second.card).toEqual(first.card);
        expect(second.cardId).toBe(first.cardId);
        expect(second.unsupported).toEqual(first.unsupported);

        const moved = serializeCard(build(spec, ["leading"]));
        expect(actionIdsOf(moved.card)).toEqual(actionIdsOf(first.card));
      }),
      { numRuns: 200, endOnFailure: true },
    );
  });
});
