import {
  OpenAiClient,
  OpenAiLanguageModel,
} from "@effect/ai-openai"
import {
  TypeSafeClient,
  TypeSafeDecisionModel,
} from "@effect/ai-typesafe"
import { Config, Layer } from "effect"
import type { TraitsConfig } from "traits"

const apiKey = Config.Redacted("OPENCODE_API_KEY")
const inferenceUrl = "https://opencode.ai/inference/go"

const layerTypeSafeClient = TypeSafeClient.layerConfig({
  apiKey,
  apiUrl: Config.succeed(`${inferenceUrl}/systemone/v1`),
})

const layerOpenAiClient = OpenAiClient.layerConfig({
  apiKey,
  apiUrl: Config.succeed(`${inferenceUrl}/openai/v1`),
})

export default {
  layerDecisionModel: TypeSafeDecisionModel.layer({
    model: "jev-1.14",
  }).pipe(Layer.provide(layerTypeSafeClient)),
  layerLanguageModel: OpenAiLanguageModel.layer({
    model: "deepseek-v4.1-flash",
    config: { strictJsonSchema: true, reasoning: { effort: "low" } },
  }).pipe(Layer.provide(layerOpenAiClient)),
} satisfies TraitsConfig
