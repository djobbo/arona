import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { definitionFromModule } from "../src/server/entry";

const component = { definition: {} };

const validModule = {
  default: {
    title: "Module",
    scenarios: [
      {
        id: "one",
        title: "One",
        discord: { component, props: { step: 1 } },
        slack: { component, props: {} },
      },
    ],
  },
};

const errorOf = (module: Readonly<Record<string, unknown>>) =>
  Effect.flip(definitionFromModule(module));

describe("entry module loading", () => {
  it.effect("accepts a default export and a named playground export", () =>
    Effect.gen(function* () {
      const fromDefault = yield* definitionFromModule(validModule);
      expect(fromDefault.scenarios[0]?.id).toBe("one");
      expect(fromDefault.title).toBe("Module");

      const fromNamed = yield* definitionFromModule({ playground: validModule.default });
      expect(fromNamed.scenarios[0]?.title).toBe("One");
    }),
  );

  it.effect("rejects a module without a definition", () =>
    Effect.gen(function* () {
      const error = yield* errorOf({ something: 1 });
      expect(error.code).toBe("playground/invalid-entry");
      expect(error.repair).toContain("default export");
    }),
  );

  it.effect("rejects a scene without a valid component", () =>
    Effect.gen(function* () {
      const error = yield* errorOf({
        default: {
          scenarios: [{ id: "bad", title: "Bad", discord: { component: null, props: {} } }],
        },
      });
      expect(error.code).toBe("playground/invalid-entry");
      expect(error.message).toContain("definePlayground");
    }),
  );

  it.effect("rejects malformed scenario fields", () =>
    Effect.gen(function* () {
      const error = yield* errorOf({
        default: { scenarios: [{ id: "bad", title: 42 }] },
      });
      expect(error.code).toBe("playground/invalid-entry");
    }),
  );
});
