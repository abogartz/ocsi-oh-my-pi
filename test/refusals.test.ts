// A provider refusal must reach the engine under its own reason, so capture
// stops asking a provider that will keep refusing. The provider's own text must
// never leave the adapter.
import test, { mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindCompletion } from "../src/completion.ts";
import { createOhMyPiMemory } from "../src/extension.ts";

const OPAQUE = "pT4kW9sZ2nX7cV5bM1jH8gF3dL6qR0yA";

// oh-my-pi resolves a failed request to a message with these fields.
let refused: { errorStatus?: number; errorMessage: string };
// The host reports a response it accepted, but not most refusals.
let accepted = false;
let streamed = false;
let requests = 0;
mock.module("@oh-my-pi/pi-ai", {
  exports: {
    async completeSimple(_model: unknown, _context: unknown, options: any) {
      requests++;
      if (accepted) options.onResponse({ status: 200, headers: {} });
      if (streamed) options.onSseEvent?.({ event: "response.failed" });
      return { stopReason: "error", content: [], ...refused };
    },
  },
});

const model = { provider: "fixture", id: "scripted", api: "openai-completions" };
const modelRegistry = { resolver: () => "test-key", find: () => model };

test("a refusal is named by a fixed phrase and never by provider text", async () => {
  const sessionManager = { getSessionId: () => "session" };
  const binding = bindCompletion({ model, modelRegistry, sessionManager }, [])!;
  for (const [errorStatus, text, code] of [
    [401, "Incorrect API key", "provider_error: authentication failed"],
    [402, "Payment required", "provider_error: quota exhausted"],
    [429, "insufficient_quota", "provider_error: quota exhausted"],
    [429, "Free usage limit reached", "provider_error: quota exhausted"],
    [429, "Weekly usage limit reached", "provider_error: quota exhausted"],
    [429, "Rate limit reached", "provider_error: rate limited"],
    // These say "quota" but reset within a minute: Gemini, Azure, DashScope.
    [429, "You exceeded your current quota", "provider_error: rate limited"],
    [429, "See aka.ms/oai/quotaincrease", "provider_error: rate limited"],
    [429, "insufficient_quota #token-limit", "provider_error: rate limited"],
    // The same model can recover from these, so they must not stop capture.
    [401, "Token expired", "provider_error"],
    [402, "Credits held by in-flight requests", "provider_error"],
    [402, "Credits held by requests in flight", "provider_error"],
    [403, "Your input was flagged by moderation", "provider_error"],
    [400, "Invalid quota field", "provider_error"],
    [404, "Not found", "provider_error"],
    [500, "authentication backend unavailable", "provider_error"],
    [undefined, "authentication failed, quota unknown", "provider_error"],
  ] as const) {
    refused = { errorStatus, errorMessage: `${text} ${OPAQUE}` };
    const error = await binding
      .generateText("p", new AbortController().signal)
      .then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
    assert.ok(error instanceof Error);
    assert.equal(error.cause, undefined);
    assert.equal(
      error.message,
      `Capture completion failed (${code})`,
      `${errorStatus} ${text}`,
    );
  }
});

test("a status the host read out of a stream error stays generic", async (t) => {
  t.after(() => {
    accepted = false;
  });
  const sessionManager = { getSessionId: () => "session" };
  const binding = bindCompletion({ model, modelRegistry, sessionManager }, [])!;
  for (const [reported, prefix] of [
    [true, ""],
    // The host reports no response for these providers.
    [false, "Ollama stream error: "],
    [false, "Error Code unknown: "],
    [false, "Codex error event: "],
    [false, "Codex response failed: "],
  ] as const) {
    accepted = reported;
    refused = {
      errorStatus: 401,
      errorMessage: `${prefix}upstream error 401 Unauthorized`,
    };
    await assert.rejects(
      binding.generateText("p", new AbortController().signal),
      { message: "Capture completion failed (provider_error)" },
      prefix,
    );
  }
});

test("Azure stream failures quoting a status do not suspend capture", async (t) => {
  t.after(() => {
    streamed = false;
  });
  const binding = bindCompletion({
    model: { ...model, api: "azure-openai-responses" },
    modelRegistry,
    sessionManager: { getSessionId: () => "session" },
  }, [])!;
  for (const status of [401, 402]) {
    refused = { errorStatus: status, errorMessage: `upstream error ${status}` };
    streamed = true;
    await assert.rejects(
      binding.generateText("p", new AbortController().signal),
      { message: "Capture completion failed (provider_error)" },
    );
    // A later HTTP refusal on the same binding must still be recognized.
    streamed = false;
    const reason = status === 401 ? "authentication failed" : "quota exhausted";
    await assert.rejects(
      binding.generateText("p", new AbortController().signal),
      { message: `Capture completion failed (provider_error: ${reason})` },
    );
  }
});

/** Runs two settled turns and returns what the engine asked for and recorded. */
async function capture(t: TestContext, errorStatus: number, text = "refused") {
  refused = { errorStatus, errorMessage: `${text} ${OPAQUE}` };
  requests = 0;
  const root = mkdtempSync(join(tmpdir(), "ocsi-omp-refusal-"));
  const previous = process.env.OPENCODE_MEMORY_DIR;
  const previousConfig = process.env.OMP_MEMORY_CONFIG;
  process.env.OPENCODE_MEMORY_DIR = join(root, "memory");
  delete process.env.OMP_MEMORY_CONFIG;
  const warnings = t.mock.method(console, "warn", () => {});
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const messages: Record<string, unknown>[] = [];
  const ctx = {
    cwd: root,
    model,
    mode: "rpc",
    modelRegistry,
    sessionManager: {
      getSessionId: () => "session",
      getEntries: () =>
        messages.map((message) => ({ type: "message", message })),
    },
  };
  const shutdownGrantMs = 5_000;
  t.after(async () => {
    try {
      await handlers.get("session_shutdown")?.({}, ctx);
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_MEMORY_DIR;
      else process.env.OPENCODE_MEMORY_DIR = previous;
      if (previousConfig === undefined) delete process.env.OMP_MEMORY_CONFIG;
      else process.env.OMP_MEMORY_CONFIG = previousConfig;
      rmSync(root, { recursive: true, force: true });
    }
  });
  await createOhMyPiMemory({
    // The seat gate keeps its database open until the process exits, and
    // Windows cannot delete an open file.
    options: { captureSeatLimit: 0 },
    captureLifetime: {
      shutdownGrantMs,
      verify: async () => ({ shutdownGrantMs }),
    },
    // With this hook, agent_end waits for the capture to finish.
    capture: (current) => bindCompletion(current, messages),
  })({
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
      handlers.set(name, handler),
    registerTool() {},
    registerCommand() {},
    sendMessage() {},
  } as never);
  const fire = async (name: string, event: unknown = {}) =>
    handlers.get(name)!(event, ctx);
  const evidence = () => {
    const dir = join(root, "memory", "evidence");
    if (!existsSync(dir)) return "";
    return readdirSync(dir)
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .join("\n");
  };
  await fire("session_start");
  for (const turn of [1, 2]) {
    messages.push(
      {
        role: "user",
        content: `Remember this project fact ${turn}: the nightly archive job keeps fourteen days of tarballs, and that retention window is a deliberate operational constraint for every future maintenance session.`,
      },
      {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "Noted." }],
      },
    );
    await fire("agent_end", { messages });
    // Move past the capture cooldown.
    now += 10 * 60_000;
  }
  assert.doesNotMatch(
    evidence() + JSON.stringify(warnings.mock.calls.map((c) => c.arguments)),
    new RegExp(OPAQUE),
  );
  const reasons = [
    ...evidence().matchAll(/^ev=auto_capture_finish .* reason=(\S+)/gm),
  ].map((match) => match[1]);
  return { requests, reasons };
}

test("only a lasting refusal stops capture on later turns", async (t) => {
  await t.test("401", async (t) => {
    assert.deepEqual(await capture(t, 401), {
      requests: 1,
      reasons: ["auth_failed"],
    });
  });
  await t.test("403", async (t) => {
    assert.deepEqual(await capture(t, 403), {
      requests: 2,
      reasons: ["capture_threw", "capture_threw"],
    });
  });
  await t.test("429 with exhausted quota", async (t) => {
    assert.deepEqual(await capture(t, 429, "insufficient_quota"), {
      requests: 1,
      reasons: ["quota_exhausted"],
    });
  });
  await t.test("429 after rate-limit backoff", async (t) => {
    assert.deepEqual(await capture(t, 429, "rate limit reached"), {
      requests: 2,
      reasons: ["rate_limited", "rate_limited"],
    });
  });
});
