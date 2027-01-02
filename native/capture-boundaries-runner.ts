import assert from "node:assert/strict";
import { join } from "node:path";
import type { ExtensionFactory } from "@oh-my-pi/pi-coding-agent";
import * as dispatcher from "@oh-my-pi/pi-coding-agent/extensibility/extensions/runner";
import { createOhMyPiMemory } from "../src/extension.ts";
import { verifyOhMyPiLifetime } from "../src/lifetime.ts";
import type { OmpAPI } from "../src/context.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";
import { readEvidenceLog } from "./evidence.ts";
import { startProvider } from "./provider.mjs";
import { openSession } from "./session.ts";

const [cwd, agentDir, scenario] = process.argv.slice(2);
const compacting = scenario.startsWith("compact");
const unanswered = scenario === "compact-shutdown-unanswered";
const fact = "The nightly archive job keeps fourteen days of tarballs.";
const other = "The release queue retains ninety days of staging manifests.";
const archive = join(cwd, "archive.txt");
const entered = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const trace: string[] = [];

const extension: ExtensionFactory = async (pi) => {
  const host: OmpAPI = pi;
  await createOhMyPiMemory({
    captureLifetime: {
      shutdownGrantMs: dispatcher.SESSION_SHUTDOWN_HANDLER_TIMEOUT_MS,
      verify: () => verifyOhMyPiLifetime(dispatcher),
    },
    options: { captureOnCompact: scenario !== "compact-disabled" },
  })({
    registerTool: (tool) => pi.registerTool(tool),
    on(name, handler) {
      host.on(name, async (event, ctx) => {
        const result = await handler(event, ctx);
        trace.push(name);
        return result;
      });
    },
  });
  if (scenario === "compact-cancelled")
    pi.on("session_before_compact", async () => ({ cancel: true }));
  if (scenario === "compact-override")
    pi.on("session_before_compact", async (event) => ({
      compaction: {
        summary: "CUSTOM",
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      },
    }));
};

function call(name: string, args: object) {
  return {
    tool_calls: [{
      index: 0, id: crypto.randomUUID(), type: "function",
      function: { name, arguments: JSON.stringify(args) },
    }],
  };
}
const replies: unknown[] = [call("read", { path: archive })];
const captures: string[] = [];
const model = await startProvider(async (request: { tools?: unknown[]; messages: unknown[] }) => {
  if (request.tools?.length) return replies.shift() ?? { content: "Done." };
  const messages = JSON.stringify(request.messages);
  if (!messages.includes("You mine one coding-agent session transcript"))
    return { content: "Verified the archive policy." };

  captures.push(messages);
  console.log("Provider received capture", captures.length);
  // Only the capture under test may return a fact. For compaction, let
  // turn-end mining complete empty first so the cooldown is active.
  if (captures.length !== (compacting ? 2 : 1)) return { content: "[]" };
  entered.resolve();
  if (!compacting || unanswered) await release.promise;
  return { content: JSON.stringify([
    { type: "context", scope: "batch", content: fact, status: "settled" },
  ]) };
});
using cleanup = { [Symbol.dispose]: model.close };
const { session } = await openSession(cwd, agentDir, model.baseUrl, {
  extensions: [extension], persistent: true,
});

function finishes(trigger: string) {
  return readEvidenceLog()
    .filter(row => row.ev === "auto_capture_finish" && row.trigger === trigger)
    .map(row => row.reason);
}
async function waitForFinish(trigger: string) {
  console.log("Waiting for auto_capture_finish", trigger);
  while (!finishes(trigger).length) await Bun.sleep(10);
  assert.deepEqual(finishes(trigger), ["completed"]);
}
async function contents() {
  return (await loadAll()).map(row => row.content);
}

async function moveTranscript() {
  await session.sessionManager.flush();
  const user = session.sessionManager.getEntries().find(
    entry => entry.type === "message" && entry.message.role === "user",
  );
  assert.ok(user);
  if (scenario === "tree") {
    assert.equal((await session.navigateTree(user.id, { summarize: false })).cancelled, false);
  } else if (scenario === "branch") {
    assert.equal((await session.branch(user.id)).cancelled, false);
  } else {
    const file = session.sessionFile;
    assert.ok(file);
    assert.equal(await session.newSession(), true);
    assert.equal(await session.switchSession(file, { keepModel: true }), true);
  }
  assert.ok(trace.includes("session_" + scenario), trace.join(", "));
}

async function checkTransition() {
  console.log("Waiting for turn capture before", scenario);
  await entered.promise;
  assert.ok(captures[0].includes(fact));
  console.log("Moving transcript with capture outstanding");
  await moveTranscript();
  assert.deepEqual(await contents(), []);
  release.resolve();
  await waitForFinish("idle");
  assert.equal(captures.length, 1);
  assert.deepEqual(await contents(), [fact], "admitted capture lost its grounding");

  replies.push(call("memory_remember", {
    type: "learning", scope: "release", content: other,
  }));
  const before = session.messages.length;
  await session.prompt("Store the new release procedure.");
  const results = session.messages.slice(before).filter(m => m.role === "toolResult");
  assert.equal(results.length, 1);
  assert.equal(results[0].toolName, "memory_remember");
  assert.match(JSON.stringify(results[0]), /Write blocked at GATE/);
}

async function checkCompaction() {
  await waitForFinish("idle");
  assert.equal(captures.length, 1);
  assert.deepEqual(await contents(), []);
  console.log("Compacting", scenario);
  if (scenario === "compact-cancelled") {
    await assert.rejects(session.compact(), /cancel/i);
    assert.ok(!trace.includes("session_compact"));
    return;
  }
  const compacted = await session.compact();
  assert.ok(trace.includes("session_compact"));
  if (scenario === "compact-override") assert.equal(compacted.summary, "CUSTOM");
  if (scenario === "compact-disabled") return;

  console.log("Waiting for compaction capture");
  await entered.promise;
  assert.ok(captures[1].includes(fact), "missing pre-compaction transcript");
  if (unanswered) return;
  if (scenario === "compact-shutdown-answered") {
    console.log("Waiting for committed memory before shutdown");
    while (!(await contents()).length) await Bun.sleep(10);
  } else {
    await waitForFinish("compaction");
    assert.deepEqual(await contents(), [fact]);
  }
}

try {
  // The second fact is grounded only in the old tool result. A leaked
  // generation would let the next turn remember it without a fresh read.
  await Bun.write(archive, compacting ? fact : [fact, other].join("\n"));
  console.log("Starting archive turn");
  await session.prompt(
    `We finished the archive change. Remember that ${fact} The batch importer respects the staging rate limit per key, which matters while wiring the importer tooling.`,
  );
  const read = session.messages.find(m => m.role === "toolResult");
  assert.ok(JSON.stringify(read)?.includes(fact), "expected successful archive read");
  if (!compacting) assert.ok(JSON.stringify(read)?.includes(other));
  if (compacting) await checkCompaction();
  else await checkTransition();
} finally {
  console.log("Disposing session");
  try {
    await session.dispose();
  } finally {
    release.resolve();
  }
}

if (compacting) {
  const skipped = scenario === "compact-cancelled" || scenario === "compact-disabled";
  assert.equal(captures.length, skipped ? 1 : 2);
  const starts = readEvidenceLog().filter(
    row => row.ev === "auto_capture_start" && row.trigger === "compaction",
  );
  assert.equal(starts.length, skipped ? 0 : 1);
  const reason = unanswered ? "host_shutdown" : "completed";
  assert.deepEqual(finishes("compaction"), skipped ? [] : [reason]);
  assert.deepEqual(await contents(), skipped || unanswered ? [] : [fact]);
} else {
  assert.deepEqual(await contents(), [fact]);
}
console.log(`BOUNDARY-PASS ${scenario}`);
