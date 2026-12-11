import { Effect, Ref, Schema } from "effect";
import { ModelOutputInvalid, ModelUnavailable } from "./errors";
import { type RenderedComponent, mapSpec } from "./map";
import { ComponentSpec, type ComponentSpec as ComponentSpecType, validateSpec } from "./spec";
import type { SpecInvalid } from "./errors";

/**
 * The optional model seam.
 *
 * Arona's authoring flow does not need a model: the spec mapper is
 * deterministic. This interface exists so a host can let a model *propose a
 * spec* from prose, and so the proposal can be validated as strictly as any
 * other untrusted input. There is no provider adapter here and no network call;
 * a host supplies the implementation.
 */

/** One completion request. Deliberately narrower than any provider SDK. */
export interface CodeModelRequest {
  /** Stable task id, such as `propose-spec`. Fakes key their responses on it. */
  readonly task: string;
  readonly system: string;
  readonly prompt: string;
}

export interface CodeModelResponse {
  readonly text: string;
}

/** A code model the host can plug in. Failure is typed, never a defect. */
export interface CodeModel {
  readonly name: string;
  readonly complete: (
    request: CodeModelRequest,
  ) => Effect.Effect<CodeModelResponse, ModelUnavailable>;
}

/** A deterministic in-process model plus the requests it received. */
export interface FakeCodeModel {
  readonly model: CodeModel;
  readonly calls: Ref.Ref<ReadonlyArray<CodeModelRequest>>;
}

/**
 * A fake model keyed by task. `"*"` answers any task.
 *
 * Everything is in memory; tests never reach a provider.
 */
export const fake = (responses: Readonly<Record<string, string>>): Effect.Effect<FakeCodeModel> =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<CodeModelRequest>>([]);
    const model: CodeModel = {
      name: "fake",
      complete: (request) =>
        Effect.gen(function* () {
          yield* Ref.update(calls, (previous) => [...previous, request]);
          const text = responses[request.task] ?? responses["*"];
          if (text === undefined) {
            return yield* new ModelUnavailable({
              model: "fake",
              message: `The fake has no response for task ${JSON.stringify(request.task)}.`,
            });
          }
          return { text };
        }),
    };
    return { model, calls };
  });

/** A model that always answers with the same text. */
export const constant = (text: string): CodeModel => ({
  name: "fake-constant",
  complete: () => Effect.succeed({ text }),
});

/** Removes one Markdown code fence around a model answer. */
export const stripFence = (text: string): string => {
  const trimmed = text.trim();
  const fenced = /^```[A-Za-z]*\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
};

export const ProposeSpecSystem = [
  "You propose an Arona component spec as JSON.",
  "Answer with JSON only. Do not wrap it in prose.",
  "The spec is a closed object: an unknown key is an error.",
  'Top-level keys: pattern ("counter", "poll", "approval", "pagination", "form", "settings"), name (PascalCase), optional description, optional command { name, description }.',
  "Pattern fields:",
  "counter: optional initial, step, label.",
  "poll: question, options [{ value, label }] (2-25), optional maxSelections.",
  "approval: request, optional approveLabel, denyLabel.",
  "pagination: pageSize, totalItems, optional itemLabel.",
  'form: title, fields (1-5), optional submitLabel. A field is { kind: "text" | "paragraph", name, label, placeholder?, required?, maxLength? } or { kind: "checkbox", name, label, defaultChecked? } or { kind: "select", name, label, options, required? }.',
  "settings: title, toggles [{ key, label, description?, default }] (1-25).",
].join("\n");

/** An explanation the model may add on top of generated source. */
export const Explanation = Schema.Struct({
  summary: Schema.String,
  risks: Schema.Array(Schema.String),
});
export type Explanation = Schema.Schema.Type<typeof Explanation>;

const decodeAnswer = <A>(
  schema: Schema.Codec<A, string, never, never>,
  model: CodeModel,
  task: string,
  text: string,
): Effect.Effect<A, ModelOutputInvalid> => {
  const answer = stripFence(text);
  if (answer.length === 0) {
    return Effect.fail(
      new ModelOutputInvalid({
        model: model.name,
        task,
        message: "The model returned an empty answer.",
      }),
    );
  }
  return Schema.decodeEffect(schema, { onExcessProperty: "error" })(answer).pipe(
    Effect.mapError(
      (error) => new ModelOutputInvalid({ model: model.name, task, message: error.message }),
    ),
  );
};

/**
 * Asks the model for a spec and validates it structurally and semantically.
 *
 * There is no retry and no repair: a wrong answer is a typed
 * `ModelOutputInvalid`, and the deterministic mapper is still available.
 */
export const proposeSpec = (
  model: CodeModel,
  prompt: string,
): Effect.Effect<ComponentSpecType, ModelUnavailable | ModelOutputInvalid | SpecInvalid> =>
  Effect.gen(function* () {
    const response = yield* model.complete({
      task: "propose-spec",
      system: ProposeSpecSystem,
      prompt,
    });
    const spec = yield* decodeAnswer(
      Schema.fromJsonString(ComponentSpec),
      model,
      "propose-spec",
      response.text,
    );
    return yield* validateSpec(spec);
  });

/** Proposes a spec from prose and renders it without a second model call. */
export const renderFromPrompt = (
  model: CodeModel,
  prompt: string,
): Effect.Effect<RenderedComponent, ModelUnavailable | ModelOutputInvalid | SpecInvalid> =>
  Effect.gen(function* () {
    const spec = yield* proposeSpec(model, prompt);
    return mapSpec(spec);
  });

/**
 * Asks the model for a short explanation of generated source.
 *
 * The answer is decoded against a closed struct, so extra keys, missing keys,
 * or prose around the JSON are rejected.
 */
export const describeComponent = (
  model: CodeModel,
  rendered: RenderedComponent,
): Effect.Effect<Explanation, ModelUnavailable | ModelOutputInvalid> =>
  Effect.gen(function* () {
    const response = yield* model.complete({
      task: "describe-component",
      system:
        'Explain generated Arona component source briefly. Answer with JSON only: {"summary": string, "risks": string[]}.',
      prompt: `Component name: ${rendered.name}\nPattern: ${rendered.pattern}\n\n${rendered.source}`,
    });
    return yield* decodeAnswer(
      Schema.fromJsonString(Explanation),
      model,
      "describe-component",
      response.text,
    );
  });
