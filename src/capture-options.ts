import type { Model, SimpleStreamOptions } from "@oh-my-pi/pi-ai";

type Fields = Record<string, unknown>;
export type CaptureOptions = ReadonlyMap<string, Fields>;

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse once at setup. Keep valid siblings and never log configuration values. */
export function parseCaptureOptions(raw: unknown): CaptureOptions {
  const entries = new Map<string, Fields>();
  if (raw === undefined) return entries;
  let invalid = !object(raw);
  for (const [ref, fields] of Object.entries(object(raw) ? raw : {})) {
    const slash = ref.indexOf("/");
    const provider = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    if (
      slash < 1 ||
      !id ||
      provider !== provider.trim() ||
      id !== id.trim() ||
      !object(fields)
    ) {
      invalid = true;
      continue;
    }
    if (Object.keys(fields).length) entries.set(ref, fields);
  }
  if (invalid)
    console.warn(
      "[ocsi-oh-my-pi] captureOptions: expected provider/id keys with sampling objects. Ignored malformed entries.",
    );
  return entries;
}

function withBudget(config: unknown, budget: number) {
  if (!object(config)) return;
  const thinking = object(config.thinkingConfig) ? config.thinkingConfig : {};
  if (thinking.thinkingLevel !== undefined) return;
  return {
    ...config,
    thinkingConfig: { ...thinking, thinkingBudget: budget },
  };
}

// The SDK has no SimpleStreamOptions field for an absolute Gemini budget.
// Its CLI builds a wire envelope, while Generative AI and Vertex serialize
// config as generationConfig after calling onPayload.
function googleBudget(
  model: Model,
  budget: number,
): SimpleStreamOptions["onPayload"] {
  return (payload, routed = model) => {
    if (
      !object(payload) ||
      routed.provider !== model.provider ||
      routed.id !== model.id
    )
      return;
    if (routed.api === "google-gemini-cli") {
      const request = payload.request;
      if (!object(request)) return;
      const generationConfig = withBudget(request.generationConfig, budget);
      if (generationConfig)
        return { ...payload, request: { ...request, generationConfig } };
    } else if (
      routed.api === "google-generative-ai" ||
      routed.api === "google-vertex"
    ) {
      const config = withBudget(payload.config, budget);
      if (config) return { ...payload, config };
    }
  };
}

const flatKeys = {
  temperature: "temperature",
  top_p: "topP",
  top_k: "topK",
  min_p: "minP",
  frequency_penalty: "frequencyPenalty",
  presence_penalty: "presencePenalty",
  repetition_penalty: "repetitionPenalty",
} as const;

/** Use native sampling options so the SDK can still enforce model restrictions. */
export function modelSampling(
  model: Model,
  fields: Fields | undefined,
  lock: Partial<SimpleStreamOptions>,
): Partial<SimpleStreamOptions> {
  if (!fields) return {};
  const sampling: Partial<SimpleStreamOptions> = {};
  switch (model.api) {
    case "google-generative-ai":
    case "google-vertex":
    case "google-gemini-cli": {
      for (const key of [
        "temperature",
        "topP",
        "topK",
        "presencePenalty",
      ] as const) {
        const value = fields[`generationConfig.${key}`];
        if (typeof value === "number" && Number.isFinite(value))
          sampling[key] = value;
      }
      const budget = fields["generationConfig.thinkingConfig.thinkingBudget"];
      // Let the SDK translate locked effort. Keep an explicit zero for off:
      // Gemini CLI can otherwise omit thinkingConfig and use server defaults.
      if (
        (!lock.disableReasoning || budget === 0) &&
        lock.reasoning === undefined &&
        typeof budget === "number" &&
        Number.isSafeInteger(budget) &&
        budget >= -1 &&
        model.reasoning &&
        model.thinking?.mode === "budget" &&
        !(
          budget === 0 &&
          model.thinking.requiresEffort &&
          !model.thinking.suppressWhenOff
        )
      )
        sampling.onPayload = googleBudget(model, budget);
      break;
    }
    case "openai-completions":
    case "openai-responses":
    case "azure-openai-responses":
    case "openrouter":
    case "anthropic-messages": {
      for (const [key, name] of Object.entries(flatKeys)) {
        const value = fields[key];
        if (typeof value === "number" && Number.isFinite(value))
          sampling[name] = value;
      }
      // Let the SDK choose the provider's effort encoding. Never pair
      // disableReasoning with a competing per-model effort.
      if (
        model.api === "openai-completions" &&
        !lock.reasoning &&
        !lock.disableReasoning &&
        model.reasoning
      ) {
        const effort = fields.reasoning_effort;
        if (effort === "none") sampling.disableReasoning = true;
        else if (typeof effort === "string") {
          const level = model.thinking?.efforts.find((item) => item === effort);
          if (level) sampling.reasoning = level;
        }
      }
      break;
    }
  }
  return sampling;
}

// Some catalog entries enable reasoning only through extraBody. Preserve
// those switches under the SDK's encoded effort, never a competing default.
function takeEffortDefaults(extra: Fields, enabled: boolean) {
  const defaults: Record<string, Fields> = {};
  if (enabled && object(extra.thinking) && extra.thinking.type === "enabled")
    defaults.thinking = { type: "enabled" };
  if (enabled && object(extra.reasoning) && extra.reasoning.enabled === true)
    defaults.reasoning = { enabled: true };
  if (!enabled || extra.enable_thinking !== true) delete extra.enable_thinking;
  if (object(extra.chat_template_kwargs)) {
    const kwargs = { ...extra.chat_template_kwargs };
    delete kwargs.reasoning_effort;
    for (const key of ["enable_thinking", "thinking"])
      if (!enabled || kwargs[key] !== true) delete kwargs[key];
    if (Object.keys(kwargs).length) defaults.chat_template_kwargs = kwargs;
    delete extra.chat_template_kwargs;
  }
  delete extra.reasoning_effort;
  delete extra.thinking;
  delete extra.reasoning;
  return defaults;
}

// 19.2.1 applies compat.extraBody *after* encoding Chat Completions sampling.
// Remove conflicts on a per-call copy so the SDK still chooses the wire dialect
// and can suppress unsupported fields. The same binding may be reused.
export function captureRequest(
  model: Model,
  fields: Fields | undefined,
  lock: Partial<SimpleStreamOptions>,
) {
  const sampling = { ...modelSampling(model, fields, lock), ...lock };
  // OpenRouter uses the Chat Completions encoder only when Responses is off.
  const chatFallback =
    model.api === "openrouter" && process.env.PI_OPENROUTER_RESPONSES === "0";
  if (!fields || (model.api !== "openai-completions" && !chatFallback))
    return { model, sampling };
  const chat = model as Model<"openai-completions">;
  if (!chat.compat?.extraBody && !chat.compat?.whenThinking?.extraBody)
    return { model, sampling };

  const request = structuredClone(chat);
  const base = request.compat;
  const effort =
    model.reasoning && (sampling.reasoning || sampling.disableReasoning);
  for (const variant of [base, base.whenThinking]) {
    if (!variant?.extraBody) continue;
    // Both variants can share the same defaults object.
    const extra = { ...variant.extraBody };
    variant.extraBody = extra;
    if (base.supportsSamplingParams && variant.supportsSamplingParams) {
      for (const [wire, key] of Object.entries(flatKeys)) {
        if (wire.endsWith("_penalty") && !variant.supportsPenaltyAndStopParams)
          continue;
        if (sampling[key] !== undefined) delete extra[wire];
      }
    }
    if (!effort) continue;
    const defaults = takeEffortDefaults(extra, !!sampling.reasoning);
    const active = sampling.reasoning ? (base.whenThinking ?? base) : base;
    if (variant !== active || !Object.keys(defaults).length) continue;
    sampling.onPayload = (payload) => {
      if (!object(payload)) return;
      const result = { ...payload };
      for (const [key, values] of Object.entries(defaults)) {
        const encoded = payload[key];
        if (encoded === undefined) result[key] = values;
        else if (object(encoded)) result[key] = { ...values, ...encoded };
      }
      return result;
    };
  }
  return { model: request, sampling };
}
