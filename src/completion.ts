import { randomUUID } from "node:crypto";
import type { CaptureGenerateOptions } from "opencode-self-improvement/host";
import type { SimpleStreamOptions } from "@oh-my-pi/pi-ai";
import type { OmpCaptureBinding } from "./capture.ts";
import { type CaptureOptions, captureRequest } from "./capture-options.ts";
import { completionFailure, providerRequest } from "./completion-error.ts";
import type { OmpContext } from "./context.ts";

/** The host's thinking-effort vocabulary; the const enum erases, so mirror its literals. */
type EffortLevel = NonNullable<SimpleStreamOptions["reasoning"]>;
const EFFORT_LEVELS: ReadonlySet<string> = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/**
 * Translate core's semantic capture intent into oh-my-pi's per-call sampling
 * vocabulary. Additive by contract: every field is null-checked, a value the
 * host cannot express is dropped, and nothing here throws — an unsupported
 * knob must never fail capture. An absent or empty block yields `{}`, so the
 * caller's spread leaves the completion options byte-identical to today.
 */
export function toOmpCaptureSampling(
  options?: CaptureGenerateOptions,
): Partial<SimpleStreamOptions> {
  const sampling: Partial<SimpleStreamOptions> = {};
  if (!options) return sampling;
  const temp = options.temp;
  if (typeof temp === "number" && Number.isFinite(temp))
    sampling.temperature = temp;
  const thinking = options.thinking;
  if (thinking === "off") {
    sampling.disableReasoning = true;
  } else if (typeof thinking === "string" && EFFORT_LEVELS.has(thinking)) {
    sampling.reasoning = thinking as EffortLevel;
  }
  return sampling;
}

/** Bind routing and transcript before any asynchronous usage or model work. */
export function bindCompletion(
  ctx: OmpContext,
  messages: readonly unknown[],
  configuredModel?: unknown,
  captureOptions?: CaptureOptions,
): OmpCaptureBinding | undefined {
  const registry = ctx.modelRegistry;
  if (!registry) return;
  let selected = ctx.model;
  if (typeof configuredModel === "string") {
    const slash = configuredModel.indexOf("/");
    if (slash <= 0 || slash === configuredModel.length - 1) return;
    try {
      selected = registry.find(
        configuredModel.slice(0, slash),
        configuredModel.slice(slash + 1),
      );
    } catch {
      throw completionFailure();
    }
    if (!selected) throw new Error("oh-my-pi capture model is unavailable");
  }
  if (!selected) return;
  const model = structuredClone(selected);
  const fields =
    configuredModel === undefined
      ? captureOptions?.get(`${model.provider}/${model.id}`)
      : undefined;
  let apiKey: ReturnType<typeof registry.resolver>;
  try {
    apiKey = registry.resolver(model, ctx.sessionManager.getSessionId());
  } catch {
    throw completionFailure();
  }
  return {
    messages: structuredClone(messages),
    model: { providerID: model.provider, id: model.id },
    async generateText(prompt, signal, options) {
      // The extension loader resolves this to the running host's SDK instance.
      const { completeSimple } = await import("@oh-my-pi/pi-ai");
      signal.throwIfAborted();
      const request = captureRequest(
        model,
        fields,
        toOmpCaptureSampling(options),
      );
      const answer = await providerRequest(() =>
        completeSimple(
          request.model,
          {
            messages: [
              { role: "user", content: prompt, timestamp: Date.now() },
            ],
            tools: [],
          },
          {
            apiKey,
            signal,
            sessionId: `memory-capture:${randomUUID()}`,
            ...request.sampling,
          },
        ),
      );
      signal.throwIfAborted();
      if (
        answer.stopReason !== "stop" ||
        answer.content.some((part) => part.type === "toolCall")
      )
        throw completionFailure(
          answer.stopReason,
          answer.content.some((part) => part.type === "toolCall"),
        );
      return answer.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
    },
  };
}
