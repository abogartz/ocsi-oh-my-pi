# Per-model capture sampling

Set `captureOptions` in `oh-my-pi.json` to change sampling for turn-end and
compaction extraction. The key must exactly match the resolved `provider/id`
for that pass, including any additional slashes in the ID.

```json
{
  "captureOptions": {
    "google/gemini-2.5-flash": {
      "generationConfig.thinkingConfig.thinkingBudget": 0
    },
    "groq/llama-3.3-70b-versatile": { "temperature": 0.4, "top_p": 0.8 }
  },
  "generateOverrides": { "options": { "temperature": 0 } }
}
```

The matching entry overrides model defaults. The global `generateOverrides`
lock wins on overlapping fields, so the Groq example sends temperature 0
and `top_p` 0.8. An explicit `captureModel` bypasses both settings.

- Google Generative AI, Vertex and Gemini CLI accept `generationConfig.temperature`,
  `generationConfig.topP`, `generationConfig.topK`, `generationConfig.presencePenalty`
  and `generationConfig.thinkingConfig.thinkingBudget`. The absolute budget
  applies to budget-based models when thinking is unlocked. An effort lock
  takes precedence. With thinking off, only an explicit zero budget applies.
  A temperature lock alone leaves the per-model budget in effect.
  Zero is ignored where the model requires thinking and cannot suppress it.
- OpenAI Chat Completions, Responses, Azure Responses, OpenRouter and Anthropic
  Messages use the SDK's numeric sampling controls. Use `temperature`, `top_p`,
  `top_k`, `min_p`, `presence_penalty`, `frequency_penalty` or `repetition_penalty`
  where supported by the API and model. Chat Completions also accepts
  `reasoning_effort` (`none` or a supported effort level). The SDK may map
  `none` to the lowest effort on a model that requires reasoning.

The SDK retains its model restrictions. Use values your provider accepts.
Malformed entries trigger one startup warning. Unlisted APIs and controls
are ignored.

## Working on the plugin

After `npm ci`, run `npm test` and `bun test ./test/wire-sampling.ts` from the
checkout. The Bun test uses the pinned SDK against a local HTTP server with
dummy credentials.
