import assert from "node:assert/strict";
import { basename, dirname, join } from "node:path";
import type { ExtensionFactory } from "@oh-my-pi/pi-coding-agent";
import { createOhMyPiMemory } from "../src/extension.ts";
import * as dispatcher from "@oh-my-pi/pi-coding-agent/extensibility/extensions/runner";
import { verifyOhMyPiLifetime } from "../src/lifetime.ts";
import { startProvider } from "./provider.mjs";
import type { OmpAPI, OmpEvents } from "../src/context.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";
import { withStoreLock } from "../node_modules/opencode-self-improvement/src/store/lock.ts";
import { openSession } from "./session.ts";

const [cwd, agentDir, scenario] = process.argv.slice(2);
const memory = createOhMyPiMemory({
  captureLifetime: {
    shutdownGrantMs: dispatcher.SESSION_SHUTDOWN_HANDLER_TIMEOUT_MS,
    verify: () => verifyOhMyPiLifetime(dispatcher),
  },
});
const PROJECT =
  "When azurite deployment reports a stale manifest: rebuild the project manifest using the cobalt queue before retrying the release.";
const OTHER =
  "When vermilion tooling reports an expired cache: refresh the shared cache using the saffron command before repeating the operation.";
const QUERY = "azurite deployment stale manifest cobalt queue";
const trace: string[] = [];
const preparationEntered = Promise.withResolvers<void>();
const preparationRelease = Promise.withResolvers<void>();
const writeEntered = Promise.withResolvers<void>();
const writeAborted = Promise.withResolvers<void>();
const shutdownEntered = Promise.withResolvers<void>();
let holdPreparation = false;
let watchWrite = false;

const probe: ExtensionFactory = async (pi) => {
  // Intercept our registrations, not host internals, while the real runner
  // still dispatches its own payloads, contexts, cancellation and shutdown.
  const host: OmpAPI = pi;
  const on: OmpAPI["on"] = (name, handler) => {
    host.on(name, async (event, ctx) => {
      trace.push(name);
      console.error("Lifecycle event:", name);
      const work = handler(event as OmpEvents[typeof name], ctx);
      if (name === "session_shutdown") shutdownEntered.resolve();
      const result = await work;
      if (name === "session_shutdown") trace.push("shutdown.finished");
      if (name === "before_agent_start" && holdPreparation) {
        preparationEntered.resolve();
        await preparationRelease.promise;
      }
      return result;
    });
  };
  await memory({
    on,
    registerTool(tool) {
      pi.registerTool({
        ...tool,
        async execute(...args) {
          const watched = watchWrite && tool.name === "memory_remember";
          const work = tool.execute(...args);
          if (watched) {
            args[2]?.addEventListener("abort", () => writeAborted.resolve(), {
              once: true,
            });
            writeEntered.resolve();
          }
          const result = await work;
          if (watched) trace.push("write.finished");
          return result;
        },
      });
    },
  });
};
// Script only agent turns. Capture and compaction must not consume tool calls.
type Request = { tools?: unknown[]; messages: { role: string; content: unknown }[] };
const agentRequests: Request[] = [];
let replies: unknown[] = [];
const model = await startProvider((request: Request) => {
  if (!request.tools?.length) return { content: "[]" };
  // Count every tool-bearing request for the abort check, even when
  // an unrelated turn must not consume a scripted response.
  agentRequests.push(request);
  const scripted = request.messages.some(m =>
    m.role === "user" && JSON.stringify(m.content)?.includes("LIFE::turn"),
  );
  if (!scripted) return { content: "[]" };
  return replies.shift() ?? { content: "LIFE-DONE" };
});
using cleanup = { [Symbol.dispose]: model.close };
const { session } = await openSession(cwd, agentDir, model.baseUrl, {
  extensions: [probe],
  persistent: true,
});
function call(name: string, args: Record<string, unknown>) {
  return {
    tool_calls: [
      {
        index: 0,
        id: crypto.randomUUID(),
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}
function prepare(steps: unknown[]) {
  replies = [...steps];
  agentRequests.length = 0;
}
function requests() {
  return agentRequests;
}
async function run(steps: unknown[], prompt = QUERY) {
  prepare(steps);
  const before = session.messages.length;
  await session.prompt(`LIFE::turn ${prompt}`);
  const added = session.messages.slice(before);
  assert.match(JSON.stringify(added), /LIFE-DONE/);
  return added
    .filter((m) => m.role === "toolResult")
    .map((m) => JSON.stringify(m));
}
const remember = (content: string, scope: string, status = "settled") =>
  call("memory_remember", { type: "learning", scope, content, status });
const systemText = async () =>
  agentRequests[0]?.messages
    .filter((m) => ["system", "developer"].includes(m.role))
    .map((m) => String(m.content))
    .join("\n") ?? "";
async function seed() {
  await Bun.write(join(cwd, "observations.txt"), PROJECT);
  const result = await run([
    call("read", { path: join(cwd, "observations.txt") }),
    remember(PROJECT, "azurite"),
  ]);
  assert.match(result[1], /Remembered: learning in azurite/);
}
try {
  if (scenario === "transcripts") {
    await seed();
    await session.sessionManager.flush();
    const originalFile = session.sessionManager.getSessionFile();
    assert.ok(originalFile);
    const originalId = session.sessionManager.getSessionId();
    assert.equal(await session.newSession(), true);
    assert.notEqual(session.sessionManager.getSessionId(), originalId);
    assert.match(
      (await run([remember(OTHER, "vermilion")]))[0],
      /Write blocked at GATE/,
    );
    assert.equal(
      await session.switchSession(originalFile, { keepModel: true }),
      true,
    );
    assert.equal(session.sessionManager.getSessionId(), originalId);
    assert.match(
      (await run([remember(OTHER, "vermilion")]))[0],
      /Write blocked at GATE/,
    );
    // Establish fresh grounding again so clear has something real to retire.
    await run([call("read", { path: join(cwd, "observations.txt") })]);
    await session.resetSessionContext();
    assert.equal(session.sessionManager.getSessionId(), originalId);
    assert.match(
      (await run([remember(OTHER, "vermilion")]))[0],
      /Write blocked at GATE/,
    );
    assert.ok((await systemText()).includes(PROJECT));
    await session.compact();
    assert.ok(trace.includes("session_compact"));
    await run([call("memory_recall", { query: QUERY })]);
    assert.ok((await systemText()).includes(PROJECT));
    assert.ok(trace.includes("session_clear"));
    assert.equal(trace.filter((x) => x === "session_switch").length, 2);
  } else if (scenario === "aborted-preparation") {
    await seed();
    await session.newSession();
    prepare([]);
    holdPreparation = true;
    const prompting = session.prompt(`LIFE::turn ${QUERY}`);
    await preparationEntered.promise;
    const aborting = session.abort();
    holdPreparation = false;
    preparationRelease.resolve();
    await Promise.all([prompting, aborting]);
    assert.equal((await requests()).length, 0);
    await run([], "Explain penguin migration.");
    assert.ok(
      !(await systemText()).includes(PROJECT),
      "aborted preparation must not freeze memory into an unrelated later request",
    );
    await run([], QUERY);
    assert.ok((await systemText()).includes(PROJECT));
  } else if (scenario === "pending-write") {
    await seed();
    const file = (await loadAll())[0]?.file;
    assert.ok(file);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    // Writes lock the file for their own UTC date. A turn may cross
    // midnight between seeding and writing, even with a 90s watchdog.
    const tomorrow = new Date(basename(file, ".logfmt"));
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const nextFile = join(dirname(file), tomorrow.toISOString().slice(0, 10) + ".logfmt");
    const held = withStoreLock(file, () =>
      withStoreLock(nextFile, async () => {
        entered.resolve();
        await release.promise;
      }),
    );
    await entered.promise;
    let prompting: Promise<unknown> | undefined;
    let aborting: Promise<void> | undefined;
    let disposing: Promise<void> | undefined;
    try {
      prepare([remember(OTHER, "vermilion")]);
      watchWrite = true;
      prompting = session.prompt(`LIFE::turn ${QUERY}`);
      await writeEntered.promise;
      aborting = session.abort();
      await writeAborted.promise;
      disposing = session.dispose();
      await shutdownEntered.promise;
      assert.ok(!trace.includes("write.finished"), "write must still be pending at shutdown");
      release.resolve();
      await Promise.all([held, prompting, aborting, disposing]);
      assert.ok(
        (await loadAll()).some((m) => m.content === OTHER),
        "an admitted write remains durable after cancellation",
      );
      assert.ok(trace.includes("write.finished"));
      assert.ok(trace.includes("shutdown.finished"));
      assert.ok(
        trace.indexOf("write.finished") < trace.indexOf("shutdown.finished"),
      );
      await session.dispose();
      assert.equal(trace.filter((x) => x === "session_shutdown").length, 1);
    } finally {
      release.resolve();
      await Promise.allSettled([held, prompting, aborting, disposing]);
    }
  } else throw new Error(`Unknown lifecycle scenario: ${scenario}`);
} catch (error) {
  console.error("Lifecycle trace:", JSON.stringify(trace));
  throw error;
} finally {
  preparationRelease.resolve();
  await session.dispose();
  await Bun.write(join(agentDir, "lifecycle.json"), JSON.stringify(trace));
}
console.log(`LIFECYCLE-PASS ${scenario}`);
