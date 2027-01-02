import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { OmpAPI, OmpContext, OmpEvents, OmpTool } from "../src/context.ts";

test("only /memory-report marks its displayed message as excluded from model context", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ocsi-omp-"));
  const env = process.env;
  process.env = { ...env, OPENCODE_MEMORY_DIR: join(cwd, "store") };
  delete process.env.OMP_MEMORY_CONFIG;
  t.after(() => {
    process.env = env;
    rmSync(cwd, { recursive: true, force: true });
  });

  const { createOhMyPiMemory } = await import("../src/extension.ts");
  const ctx = { cwd, sessionManager: { getSessionId: () => "test" } };
  const commands = new Map<
    string,
    (args: string, ctx: OmpContext) => Promise<void>
  >();
  const tools = new Map<string, OmpTool>();
  const sent: Parameters<NonNullable<OmpAPI["sendMessage"]>>[] = [];
  const hooks: {
    [K in keyof OmpEvents]?: (
      event: OmpEvents[K],
      ctx: OmpContext,
    ) => Promise<unknown>;
  } = {};
  await createOhMyPiMemory({ options: { autoCapture: false } })({
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerTool: (tool) => tools.set(tool.name, tool),
    sendMessage: (...args) => sent.push(args),
    on(name, handler) {
      Object.assign(hooks, { [name]: handler });
    },
  });

  try {
    assert.equal(commands.has("memory"), false);
    await commands.get("memory-report")!("", ctx);
    const [report, options] = sent[0];
    assert.equal(report.customType, "memory-report");
    assert.match(report.content, /^STORE$/m);
    assert.equal(report.display, true);
    assert.equal(report.excludeFromContext, true);
    assert.equal(options?.triggerTurn, false);

    const result = await tools.get("memory_status")!.execute(
      "call",
      {},
      undefined,
      undefined,
      ctx,
    );
    assert.match(result.content[0].text, /^STORE$/m);
    assert.equal(sent.length, 1);

    await commands.get("repo-init")!("", ctx);
    const [init] = sent[1];
    assert.equal(init.customType, "repo-init");
    assert.equal(init.display, true);
    assert.equal(init.excludeFromContext, undefined);

    // Another extension can use the same custom type without opting out.
    const messages = [
      { role: "custom", customType: "memory-report", content: "other" },
      { role: "user", content: "continue" },
    ];
    const original = structuredClone(messages);
    assert.equal(await hooks.context!({ messages }, ctx), undefined);
    assert.deepEqual(messages, original);
  } finally {
    await hooks.session_shutdown!({}, ctx);
  }
});
