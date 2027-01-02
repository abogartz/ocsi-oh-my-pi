// The capture binding must be in scope when agent_end reports usage, because
// the cadence pass starts there. A binding that cannot be built must not cost
// the turn its usage receipt or stop a compaction.
import test, { mock, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOhMyPiMemory } from "../src/extension.ts";

const FACT =
  "Remember this project fact: the nightly archive job keeps fourteen days of tarballs, and that retention window is a deliberate operational constraint. We reviewed the archive and importer configuration, checked the deployment procedure, and confirmed the constraint should be kept for future maintenance sessions.";

const prompts: string[] = [];
let waiting: { count: number; resolve: () => void }[] = [];
mock.module("@oh-my-pi/pi-ai", {
  exports: {
    async completeSimple(_model: unknown, context: any) {
      prompts.push(context.messages[0].content);
      for (const entry of waiting)
        if (prompts.length >= entry.count) entry.resolve();
      return { stopReason: "stop", content: [{ type: "text", text: "[]" }] };
    },
  },
});

/** Resolves when `count` capture requests have reached the provider. */
function received(count: number): Promise<void> {
  if (prompts.length >= count) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const watchdog = setTimeout(
      () =>
        reject(
          new Error(
            `provider saw ${prompts.length} of ${count} capture requests`,
          ),
        ),
      10_000,
    );
    waiting.push({
      count,
      resolve() {
        clearTimeout(watchdog);
        resolve();
      },
    });
  });
}

const registry = {
  resolver: () => "test-key",
  find: (provider: string, id: string) =>
    provider === "fixture" && id === "scripted"
      ? { provider, id, api: "openai-completions" }
      : undefined,
};

async function install(
  t: TestContext,
  options: Record<string, unknown>,
  modelRegistry: unknown = registry,
) {
  prompts.length = 0;
  waiting = [];
  const root = mkdtempSync(join(tmpdir(), "ocsi-omp-binding-"));
  const previous = process.env.OPENCODE_MEMORY_DIR;
  const previousConfig = process.env.OMP_MEMORY_CONFIG;
  process.env.OPENCODE_MEMORY_DIR = join(root, "memory");
  delete process.env.OMP_MEMORY_CONFIG;
  const warnings = t.mock.method(console, "warn", () => {});
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const entries: Record<string, unknown>[] = [];
  const ctx = {
    cwd: root,
    model: undefined,
    mode: "rpc",
    modelRegistry,
    sessionManager: {
      getSessionId: () => "session",
      getEntries: () => entries,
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
    options: { captureSeatLimit: 0, ...options },
    captureLifetime: {
      shutdownGrantMs,
      verify: async () => ({ shutdownGrantMs }),
    },
  })({
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
      handlers.set(name, handler),
    registerTool() {},
    registerCommand() {},
    sendMessage() {},
  } as never);
  const fire = async (name: string, event: unknown = {}) =>
    handlers.get(name)!(event, ctx);
  await fire("session_start");
  const evidence = (event: string) => {
    const dir = join(root, "memory", "evidence");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((file) => file.endsWith(".logfmt"))
      .flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n"))
      .filter((line) => line.startsWith(`ev=${event} `));
  };
  return {
    fire,
    evidence,
    warnings,
    messages: () => entries.map((entry) => entry.message),
    /** One completed exchange: a user message and an assistant with usage. */
    exchange(text: string, input: number, stopReason = "stop") {
      entries.push(
        { type: "message", message: { role: "user", content: text } },
        {
          type: "message",
          message: {
            role: "assistant",
            stopReason,
            content: [{ type: "text", text: "Noted." }],
            usage: { input, cacheRead: 0, cacheWrite: 0, output: 5 },
          },
        },
      );
    },
  };
}

test("the default cadence counts five distinct usage reports", async (t) => {
  const omp = await install(t, { captureModel: "fixture/scripted" });
  for (let i = 1; i <= 4; i++) {
    omp.exchange(`Report ${i}. ${FACT}`, 100);
    await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  }
  // Replaying the fourth cumulative total must not advance the cadence.
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  omp.exchange("The fifth report adds an importer requirement.", 100);
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  await received(1);
  assert.match(prompts[0], /fifth report/);
  assert.equal(omp.evidence("auto_capture_start").length, 1);
});

test("a failed snapshot does not print host data or interrupt usage", async (t) => {
  const omp = await install(t, { captureModel: "fixture/scripted" }, {
    find: () => ({
      provider: "fixture",
      id: "scripted",
      get metadata() { throw new Error("private host detail"); },
    }),
  });
  omp.exchange(FACT, 100);
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  assert.equal(omp.evidence("session_usage").length, 1);
  assert.equal(omp.warnings.mock.callCount(), 1);
  assert.doesNotMatch(String(omp.warnings.mock.calls[0].arguments), /private host detail/);
});

test("every Nth usage report captures the current transcript", async (t) => {
  const omp = await install(t, {
    captureModel: "fixture/scripted",
    captureEveryNTurns: 2,
  });
  // Both ends will continue, so only the cadence can start a capture.
  omp.exchange(FACT, 100);
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  assert.deepEqual(omp.evidence("auto_capture_start"), []);
  omp.exchange("The importer runs after the archive job.", 200);
  await omp.fire("agent_end", {
    messages: omp.messages(),
    willContinue: true,
    awaitingAsyncWork: true,
  });
  await received(1);
  assert.match(prompts[0], /fourteen days of tarballs/);
  assert.match(prompts[0], /importer runs after the archive job/);
  const starts = omp.evidence("auto_capture_start");
  assert.equal(starts.length, 1);
  assert.match(starts[0], / trigger=turn /);
  assert.match(starts[0], / model=fixture\/scripted /);
});

test("a turn that will continue does not start the idle capture", async (t) => {
  const omp = await install(t, {
    captureModel: "fixture/scripted",
    captureEveryNTurns: 0,
  });
  omp.exchange(FACT, 100);
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  assert.deepEqual(omp.evidence("auto_capture_start"), []);
  await omp.fire("agent_end", { messages: omp.messages() });
  await received(1);
  assert.match(omp.evidence("auto_capture_start")[0], / trigger=idle /);
  assert.equal(prompts.length, 1);
});

test("autoCapture off reports usage without binding a capture model", async (t) => {
  const find = t.mock.fn(() => undefined);
  const omp = await install(
    t,
    { autoCapture: false, captureModel: "fixture/gone", captureEveryNTurns: 1 },
    { ...registry, find },
  );
  omp.exchange(FACT, 100);
  await omp.fire("agent_end", { messages: omp.messages() });
  assert.equal(find.mock.callCount(), 0);
  assert.equal(omp.evidence("session_usage").length, 1);
  assert.deepEqual(omp.evidence("auto_capture_skipped"), []);
});

test("a run the user stopped does not start a cadence capture", async (t) => {
  const omp = await install(t, {
    captureModel: "fixture/scripted",
    captureEveryNTurns: 1,
  });
  // This end will continue, so only the cadence could start a capture.
  omp.exchange(FACT, 100, "aborted");
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  assert.equal(omp.evidence("session_usage").length, 1);
  // Settling the next run always captures, after any pass still in flight. A
  // request for the stopped run would arrive first, without the new text.
  omp.exchange("The importer runs after the archive job.", 200);
  await omp.fire("agent_end", { messages: omp.messages() });
  await received(1);
  assert.match(prompts[0], /importer runs after the archive job/);
});

test("an unavailable capture model keeps usage, records one skip per turn and warns once", async (t) => {
  const omp = await install(t, {
    captureModel: "fixture/gone",
    captureEveryNTurns: 5,
  });
  omp.exchange(FACT, 111);
  await omp.fire("agent_end", { messages: omp.messages(), willContinue: true });
  assert.deepEqual(omp.evidence("auto_capture_skipped"), []);
  omp.exchange("The importer runs after the archive job.", 222);
  await omp.fire("agent_end", { messages: omp.messages() });
  const receipts = omp.evidence("session_usage");
  assert.equal(receipts.length, 2);
  assert.match(receipts[0], / input=111 /);
  const skips = omp.evidence("auto_capture_skipped");
  assert.equal(skips.length, 1);
  assert.match(skips[0], / reason=binding_unavailable\b/);
  assert.deepEqual(
    omp.warnings.mock.calls.map((call) => call.arguments),
    [
      [
        "[opencode-self-improvement] auto-capture skipped: oh-my-pi capture model or transcript is unavailable (warned once)",
      ],
    ],
  );
});

test("an unavailable capture model does not make compaction preparation fail", async (t) => {
  const omp = await install(t, { captureModel: "fixture/gone" });
  omp.exchange(FACT, 100);
  await omp.fire("session_before_compact", {
    signal: new AbortController().signal,
    preparation: { messagesToSummarize: [], turnPrefixMessages: [] },
  });
  const skips = omp.evidence("auto_capture_skipped");
  assert.equal(skips.length, 1);
  assert.match(skips[0], / reason=binding_unavailable\b/);
});
