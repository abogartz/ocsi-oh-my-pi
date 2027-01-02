// Run with `bun test ./test/wire-sampling.ts`. The real SDK imports Bun APIs.
import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBundledModel } from "@oh-my-pi/pi-catalog";
import { bindCompletion } from "../src/completion.ts";

const budget = "generationConfig.thinkingConfig.thinkingBudget";

function recorder(text = "ok") {
  const bodies: Record<string, any>[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.json());
      const google = request.url.includes("streamGenerateContent");
      const chunk = google
        ? {
            candidates: [
              {
                content: { role: "model", parts: [{ text }] },
                finishReason: "STOP",
              },
            ],
          }
        : {
            id: "test",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "ok" },
                finish_reason: "stop",
              },
            ],
          };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\n` +
          (google ? "" : "data: [DONE]\n\n"),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { server, bodies };
}

test("completeSimple serializes capture sampling against loopback", async () => {
  const { server, bodies } = recorder();
  try {
    const flash = getBundledModel("google", "gemini-2.5-flash")!;
    const llama = getBundledModel("groq", "llama-3.3-70b-versatile")!;
    const oss = getBundledModel("groq", "openai/gpt-oss-120b")!;
    const entries = new Map<string, Record<string, unknown>>([
      [
        "google/gemini-2.5-flash",
        { [budget]: 512, "generationConfig.topP": 0.7 },
      ],
      ["groq/llama-3.3-70b-versatile", { temperature: 0.9, top_p: 0.8 }],
      ["groq/openai/gpt-oss-120b", { reasoning_effort: "high" }],
    ]);
    async function send(model: typeof flash | typeof llama, locked = false) {
      const binding = bindCompletion(
        {
          cwd: ".",
          model: { ...model, baseUrl: server.url.origin },
          modelRegistry: { resolver: () => "test-key", find: () => undefined },
          sessionManager: { getSessionId: () => "test" },
        },
        [],
        undefined,
        entries,
      )!;
      const result = await binding.generateText(
        "extract",
        AbortSignal.timeout(4000),
        locked ? { temp: 0, thinking: "off" } : undefined,
      );
      expect(result).toBe("ok");
      return bodies.at(-1)!;
    }
    expect((await send(flash)).generationConfig).toMatchObject({
      topP: 0.7,
      thinkingConfig: { includeThoughts: false, thinkingBudget: 512 },
    });
    expect((await send(flash, true)).generationConfig).toMatchObject({
      temperature: 0,
      topP: 0.7,
      thinkingConfig: { includeThoughts: false, thinkingBudget: 0 },
    });
    expect(await send(llama)).toMatchObject({ temperature: 0.9, top_p: 0.8 });
    expect(await send(llama, true)).toMatchObject({
      temperature: 0,
      top_p: 0.8,
    });
    expect((await send(oss)).reasoning_effort).toBe("high");
    expect((await send(oss, true)).reasoning_effort).not.toBe("high");
    const restricted = {
      ...llama,
      compat: { ...llama.compat, supportsSamplingParams: false },
    };
    expect(await send(restricted)).not.toHaveProperty("top_p");
    // The SDK applies compat.extraBody after encoding its own options.
    const defaults = { temperature: 0.7, top_p: 0.95, seed: 42 };
    const custom = {
      ...llama,
      compat: { ...llama.compat, extraBody: defaults },
    };
    expect(await send(custom)).toMatchObject({
      temperature: 0.9,
      top_p: 0.8,
      seed: 42,
    });
    entries.set("groq/llama-3.3-70b-versatile", { top_p: 0.5 });
    expect(await send(custom, true)).toMatchObject({
      temperature: 0,
      top_p: 0.5,
      seed: 42,
    });
    expect(
      await send(
        {
          ...restricted,
          compat: { ...restricted.compat, extraBody: defaults },
        },
        true,
      ),
    ).toMatchObject(defaults);
    entries.delete("groq/llama-3.3-70b-versatile");
    expect(await send(custom)).toMatchObject(defaults);
    entries.set("groq/openai/gpt-oss-120b", { reasoning_effort: "low" });
    const compat = {
      ...oss.compat,
      extraBody: { reasoning_effort: "high", seed: 7 },
    };
    expect(await send({ ...oss, compat })).toMatchObject({
      reasoning_effort: "low",
      seed: 7,
    });
    expect(
      await send({ ...oss, compat: { ...oss.compat, whenThinking: compat } }),
    ).toMatchObject({ reasoning_effort: "low", seed: 7 });
    const template = {
      ...compat,
      extraBody: {
        ...compat.extraBody,
        thinking: { type: "enabled" },
        chat_template_kwargs: { enable_thinking: true, custom: 42 },
      },
    };
    const locked = await send({ ...oss, compat: template }, true);
    expect(locked.reasoning_effort).not.toBe("high");
    expect(locked).not.toHaveProperty("thinking");
    expect(locked.chat_template_kwargs).toEqual({ custom: 42 });
    const shared = { ...template, whenThinking: template };
    const enabled = await send({ ...oss, compat: shared });
    expect(enabled.reasoning_effort).toBe("low");
    expect(enabled.chat_template_kwargs).toEqual({
      enable_thinking: true,
      custom: 42,
    });

    // Some bundled models rely on whenThinking.extraBody to turn reasoning on.
    const deepseek = getBundledModel("deepseek", "deepseek-v4-flash")!;
    entries.set("deepseek/deepseek-v4-flash", { reasoning_effort: "max" });
    expect(await send(deepseek)).toMatchObject({
      thinking: { type: "enabled" },
      reasoning_effort: "max",
    });
    const modular = getBundledModel("modular", "google/gemma-4-31b-it")!;
    entries.set("modular/google/gemma-4-31b-it", { reasoning_effort: "high" });
    expect((await send(modular)).reasoning).toMatchObject({
      enabled: true,
      effort: "high",
    });
    // Use the bundled Qwen dialect without Alibaba's provider-specific auth.
    const qwen = getBundledModel("alibaba-token-plan", "qwen3.8-flash")!;
    entries.set("local/qwen3.8-flash", { reasoning_effort: "low" });
    expect(await send({ ...qwen, provider: "local" })).toMatchObject({
      enable_thinking: true,
      reasoning_effort: "low",
    });
    expect(bodies).toHaveLength(18);
  } finally {
    server.stop(true);
  }
});

test("OpenRouter chat fallback keeps capture sampling over model defaults", async () => {
  const { server, bodies } = recorder();
  const previous = process.env.PI_OPENROUTER_RESPONSES;
  try {
    process.env.PI_OPENROUTER_RESPONSES = "0";
    const base = getBundledModel("openrouter", "openai/gpt-4o-mini")!;
    const extraBody = { temperature: 0.7, top_p: 0.95, seed: 42 };
    const binding = bindCompletion(
      {
        cwd: ".",
        model: {
          ...base,
          baseUrl: server.url.origin,
          compat: { ...base.compat, extraBody },
        },
        modelRegistry: { resolver: () => "test-key", find: () => undefined },
        sessionManager: { getSessionId: () => "test" },
      },
      [],
      undefined,
      new Map([["openrouter/openai/gpt-4o-mini", { temperature: 0.9, top_p: 0.8 }]]),
    )!;
    await binding.generateText("extract", AbortSignal.timeout(4000));
    await binding.generateText("extract", AbortSignal.timeout(4000), { temp: 0 });
    expect(bodies[0]).toMatchObject({ temperature: 0.9, top_p: 0.8, seed: 42 });
    expect(bodies[1]).toMatchObject({ temperature: 0, top_p: 0.8, seed: 42 });
  } finally {
    if (previous === undefined) delete process.env.PI_OPENROUTER_RESPONSES;
    else process.env.PI_OPENROUTER_RESPONSES = previous;
    server.stop(true);
  }
});

for (const trigger of ["agent_end", "session_compact"]) {
  test(`${trigger} uses oh-my-pi.json and the model bound before capture`, async () => {
    const { server, bodies } = recorder("[]");
    const root = mkdtempSync(join(tmpdir(), "omp-sampling-"));
    const config = join(root, "oh-my-pi.json");
    try {
      writeFileSync(
        config,
        JSON.stringify({
          captureOptions: {
            "google/gemini-2.5-flash": {
              [budget]: 0,
              "generationConfig.topP": 0.7,
            },
          },
          generateOverrides: {
            options: { temperature: 0, reasoning_effort: "high" },
          },
          captureEveryNTurns: 0,
          captureRequestTimeoutMs: 5000,
        }),
      );
      // Let the engine release its cached SQLite handles before cleanup on Windows.
      const child = Bun.spawn(
        [
          process.execPath,
          join(import.meta.dir, "fixtures/capture.ts"),
          trigger,
          server.url.origin,
        ],
        {
          env: {
            ...process.env,
            OPENCODE_MEMORY_DIR: root,
            OPENCODE_COMMANDS_DIR: join(root, "commands"),
            OMP_MEMORY_CONFIG: config,
          },
          stderr: "inherit",
          timeout: 15000,
        },
      );
      expect(await child.exited).toBe(0);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].generationConfig).toMatchObject({
        temperature: 0,
        topP: 0.7,
      });
      expect(bodies[0].generationConfig.thinkingConfig.thinkingBudget).toBe(
        24576,
      );
    } finally {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
}
