import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import * as Pagination from "./pagination";

const message = fc.oneof(
  fc.constant(Pagination.Message.ClickedFirst()),
  fc.constant(Pagination.Message.ClickedPrev()),
  fc.constant(Pagination.Message.ClickedNext()),
  fc.constant(Pagination.Message.ClickedLast()),
);

describe("Pagination invariants", () => {
  it("keeps the page inside the document for any message sequence", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: -10, max: 110 }),
        fc.array(message, { maxLength: 40 }),
        (totalPages, initialPage, messages) => {
          let model = Pagination.init({ totalPages, initialPage });
          for (const next of messages) {
            const before = model;
            model = Pagination.transition(model, next);
            const total = Math.max(0, Math.trunc(totalPages));
            if (model.totalPages !== total) return false;
            if (total === 0) {
              if (model.page !== 0) return false;
              continue;
            }
            if (model.page < 1 || model.page > total) return false;
            if (Pagination.canGoPrev(model) !== model.page > 1) return false;
            if (Pagination.canGoNext(model) !== model.page < total) return false;
            const direction = Pagination.Message.match(next, {
              ClickedFirst: () => 0,
              ClickedPrev: () => -1,
              ClickedNext: () => 1,
              ClickedLast: () => 0,
            });
            if (direction === 1 && model.page < before.page) return false;
            if (direction === -1 && model.page > before.page) return false;
          }
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });

  it("reaches the exact ends from any page", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: -5, max: 105 }),
        (totalPages, initialPage) => {
          const start = Pagination.init({ totalPages, initialPage });
          const first = Pagination.transition(start, Pagination.Message.ClickedFirst());
          const last = Pagination.transition(start, Pagination.Message.ClickedLast());
          return first.page === 1 && last.page === totalPages;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("round-trips next then previous inside the range", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 50 }),
        fc.integer({ min: 1, max: 49 }),
        (total, page) => {
          const start: Pagination.Model = {
            page: Math.min(page, total),
            totalPages: total,
          };
          if (start.page >= total) return true;
          const moved = Pagination.transition(start, Pagination.Message.ClickedNext());
          const back = Pagination.transition(moved, Pagination.Message.ClickedPrev());
          return back.page === start.page;
        },
      ),
      { numRuns: 100 },
    );
  });

  it("renders an indicator only for a non-empty range", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 }), (total) => {
        const model = Pagination.init({ totalPages: total });
        const text = Pagination.indicator(model);
        return total === 0 ? text === "No pages" : text === `Page 1 of ${total}`;
      }),
      { numRuns: 50 },
    );
  });

  it("saturates repeated moves at the ends", () => {
    expect(
      Pagination.transition({ page: 3, totalPages: 3 }, Pagination.Message.ClickedNext()).page,
    ).toBe(3);
    expect(
      Pagination.transition({ page: 1, totalPages: 3 }, Pagination.Message.ClickedPrev()).page,
    ).toBe(1);
  });
});
