import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import * as Poll from "./poll";

const choice = fc.integer({ min: 0, max: 19 });

describe("Poll invariants", () => {
  it("keeps counts consistent for any vote and close sequence", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.array(
          fc.oneof(
            fc.record({ kind: fc.constant("vote" as const), at: choice }),
            fc.record({ kind: fc.constant("close") }),
          ),
          {
            maxLength: 40,
          },
        ),
        (optionCount, actions) => {
          const options = Array.from({ length: optionCount }, (_, index) => ({
            id: `opt-${index}`,
            label: `Option ${index}`,
          }));
          let model = Poll.init({ question: "Pick", options });
          for (const action of actions) {
            const before = model;
            if (action.kind === "close") {
              model = Poll.transition(model, Poll.Message.Closed()).model;
              if (model.totalVotes !== before.totalVotes) return false;
            } else {
              const id = `opt-${Math.min(action.at, optionCount - 1)}`;
              model = Poll.transition(model, Poll.Message.Voted({ optionId: id })).model;
              if (model.closed && model.totalVotes !== before.totalVotes) return false;
              if (!model.closed && before.votedOptionId === null) {
                if (model.totalVotes !== before.totalVotes + 1) return false;
              }
            }
            const sum = model.results.reduce((total, result) => total + result.votes, 0);
            if (sum !== model.totalVotes) return false;
            if (model.results.some((result) => result.votes < 0)) return false;
            if (model.votedOptionId !== null && model.totalVotes > 1) return false;
          }
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });

  it("never counts a second vote", () => {
    fc.assert(
      fc.property(fc.array(choice, { minLength: 2, maxLength: 10 }), (votes) => {
        const options = Array.from({ length: 20 }, (_, index) => ({
          id: `opt-${index}`,
          label: `Option ${index}`,
        }));
        let model = Poll.init({ question: "Pick", options });
        for (const at of votes) {
          model = Poll.transition(model, Poll.Message.Voted({ optionId: `opt-${at}` })).model;
        }
        return model.totalVotes === 1;
      }),
      { numRuns: 100 },
    );
  });

  it("keeps percentages in range", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        (votes, total) => {
          const percentage = Poll.percentage(votes, Math.max(votes, total));
          return percentage >= 0 && percentage <= 100;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("collapses duplicate option ids", () => {
    const model = Poll.init({
      question: "Pick",
      options: [
        { id: "a", label: "A" },
        { id: "a", label: "A again" },
        { id: "b", label: "B" },
      ],
    });
    expect(model.results).toHaveLength(2);
    expect(model.results.map((result) => result.id)).toEqual(["a", "b"]);
  });
});
