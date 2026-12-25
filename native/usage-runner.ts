import assert from "node:assert/strict";
import { join } from "node:path";
import type { ExtensionFactory } from "@oh-my-pi/pi-coding-agent";
import { createOhMyPiMemory } from "../src/extension.ts";
import type { OmpAPI, OmpContext, OmpTool } from "../src/context.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { captureLagLines } from "../node_modules/opencode-self-improvement/src/status/metrics.ts";
import { summarizeHarnessActivity } from "../node_modules/opencode-self-improvement/src/status/harness-stats.ts";
import { openSession } from "./session.ts";

const [cwd, agentDir, baseUrl, phase] = process.argv.slice(2);
const manifest = join(agentDir, "usage-session.json");
const saved = phase === "resume" ? await Bun.file(manifest).json() : undefined;
const memory = createOhMyPiMemory({ options: { autoCapture: false } });
let context: OmpContext;
let reportTool: OmpTool;
let updates = 0;
let settled = Promise.withResolvers<void>();
let cancel = false;
const entered = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const probe: ExtensionFactory = async (pi) => {
  const host: OmpAPI = pi;
  await memory({
    on: (name, handler) => host.on(name, handler),
    registerTool(tool) {
      if (tool.name === "memory_status") reportTool = tool;
      pi.registerTool(tool);
    },
  });
  pi.on("session_start", async (_event, ctx) => {
    context = ctx;
  });
  pi.on("message_update", async ({ message }) => {
    if (message.role === "assistant" && message.usage.input > 0) updates++;
  });
  pi.on("agent_end", async () => {
    settled.resolve();
  });
  pi.on("before_agent_start", async () => {
    if (cancel) {
      entered.resolve();
      await release.promise;
    }
  });
};
// A surviving aggregate alone cannot tell us whether restart reported the
// same history again or simply read the last process's totals from disk.
const checkReceipts = async (id: string, afterThirdTurn = false) => {
  let count = 0;
  for (const line of await captureLagLines()) {
    const row = parseLine(line);
    if (row?.ev !== "session_usage" || row.harness !== "oh-my-pi") continue;
    assert.equal(row.session, id);
    // The aggregate only retains the latest snapshot. Check earlier ones
    // too, allowing the SDK to repeat a total on restart or shutdown.
    const input = Number(row.input);
    const totals = [row.read, row.write, row.output, row.reasoning].map(Number);
    if (input === 111) assert.deepEqual(totals, [5, 2, 20, 4]);
    else if (input === 222) {
      assert.deepEqual(totals, [12, 5, 44, 6]);
      count++;
    } else {
      assert.ok(afterThirdTurn && input === 300, `Unexpected input total ${input}`);
      assert.deepEqual(totals, [20, 6, 60, 7]);
    }
  }
  return count;
};
const prior = saved ? await checkReceipts(saved.id) : 0;
const { session } = await openSession(cwd, agentDir, baseUrl, {
  extensions: [probe],
  persistent: true,
  sessionFile: saved?.file,
});
const stats = async () =>
  summarizeHarnessActivity(await captureLagLines(), []).harnesses.find(
    (g) => g.harness === "oh-my-pi",
  )?.usage;
const report = async () =>
  (await reportTool.execute("report", {}, undefined, undefined, context))
    .content[0]!.text;
async function turn(prompt: string) {
  settled = Promise.withResolvers<void>();
  updates = 0;
  await session.prompt(prompt);
  await settled.promise;
  assert.ok(updates > 0);
}
const id = session.sessionManager.getSessionId();
let expectedUsage: Awaited<ReturnType<typeof stats>>;
try {
  if (phase === "write") {
    assert.equal(await stats(), null);
    for (let i = 0; i < 2; i++) {
      await turn("USAGE::turn finish this response");
      assert.equal((await stats())?.input, 111 * (i + 1));
    }
    const before = await stats();
    expectedUsage = before;
    assert.equal(before?.output, 44);
    assert.equal(before?.sessions, 1);
    assert.equal(before?.reasoning, 6);
    assert.equal(before?.read, 12);
    assert.equal(before?.write, 5);
    assert.ok(await checkReceipts(id));
    cancel = true;
    const prompting = session.prompt("USAGE::turn cancel before sending");
    await Promise.race([
      entered.promise,
      prompting.then(() => assert.fail("Prompt finished before preparation")),
    ]);
    const aborting = session.abort();
    release.resolve();
    await Promise.all([prompting, aborting]);
    // Cancellation need not emit a receipt. The provider request count and
    // the reopened assistant history also check that this turn never ran.
    assert.deepEqual(await stats(), before);
    await session.sessionManager.flush();
    const file = session.sessionManager.getSessionFile();
    assert.ok(file);
    await Bun.write(manifest, JSON.stringify({ file, id, stats: before }));
  } else {
    assert.equal(id, saved.id);
    assert.deepEqual(
      session.messages.flatMap(m => m.role === "assistant" ? [m.stopReason] : []),
      ["stop", "stop"],
    );
    assert.ok(prior > 0 && (await checkReceipts(id)) > prior, "Missing resumed usage receipt");
    assert.deepEqual(await stats(), saved.stats);
    assert.match(await report(), /input 222/);
    assert.match(await report(), /oh-my-pi: credited retrievals/);
    await turn("USAGE::resume continue after restart");
    const resumed = await stats();
    expectedUsage = resumed;
    assert.equal(resumed?.sessions, 1);
    assert.equal(resumed?.input, 300);
    assert.equal(resumed?.read, 20);
    assert.equal(resumed?.write, 6);
    assert.equal(resumed?.output, 60);
    assert.equal(resumed?.reasoning, 7);
  }
} finally {
  release.resolve();
  await session.dispose();
}
await checkReceipts(id, phase === "resume");
assert.deepEqual(await stats(), expectedUsage, "Shutdown changed session usage");
console.log(`USAGE-PASS ${phase}`);
