import assert from "node:assert/strict";
import { join } from "node:path";
import type { ExtensionFactory } from "@oh-my-pi/pi-coding-agent";
import * as dispatcher from "@oh-my-pi/pi-coding-agent/extensibility/extensions/runner";
import { createOhMyPiMemory } from "../src/extension.ts";
import { verifyOhMyPiLifetime } from "../src/lifetime.ts";
import { parseLine } from "../node_modules/opencode-self-improvement/src/core/logfmt/format.ts";
import { captureLagLines } from "../node_modules/opencode-self-improvement/src/status/metrics.ts";
import { resolveRepo } from "../node_modules/opencode-self-improvement/src/identity/repokey.ts";
import { PULL_HEADER } from "../node_modules/opencode-self-improvement/src/inject/pull.ts";
import { appendMemory } from "../node_modules/opencode-self-improvement/src/store/files/append.ts";
import { readRides } from "../node_modules/opencode-self-improvement/src/telemetry/ledger.ts";
import { startProvider } from "./provider.mjs";
import { openSession } from "./session.ts";

const [cwd, agentDir, scenario] = process.argv.slice(2);
const FACT =
  "When azurite deployment reports a stale manifest: rebuild the project manifest using the cobalt queue before retrying the release.";
// A guest's absolute path contains "project", itself a term in the fact.
// Use relative read arguments so only the intended input can match.
const matchingArgs = scenario === "matching-arguments";
const file = matchingArgs
  ? "azurite-deployment-stale-manifest-cobalt-queue.txt"
  : "observations.txt";
const observation = matchingArgs
  ? "The checklist is ready."
  : "azurite deployment stale manifest cobalt queue";
await Bun.write(join(cwd, file), observation);
const seed = (content: string) => appendMemory({
  type: "learning",
  scope: "azurite",
  content,
  repo: resolveRepo(cwd).key,
});
const id = await seed(FACT);
const mixed = scenario === "mixed";
const sibling = "Check the cobalt queue for pending azurite deployment tasks before clearing the stale manifest.";
const siblingId = mixed ? await seed(sibling) : undefined;
const clip = scenario === "clipped" || mixed;
let placed: boolean | undefined;
const formatter: ExtensionFactory = (pi) => {
  pi.on("tool_result", async (event) => {
    if (event.toolName !== "read") return;
    placed = JSON.stringify(event.content).includes(FACT);
    if (clip) {
      assert.ok(
        placed,
        "the formatter must see a placed memory before removing it",
      );
      return {
        content: event.content.map((part) =>
          part.type === "text"
            ? {
                ...part,
                text: part.text
                  .split("\n")
                  .filter((line) => !line.includes(FACT))
                  .join("\n"),
              }
            : part,
        ),
      };
    }
  });
};
const memory: ExtensionFactory = createOhMyPiMemory({
  captureLifetime: {
    shutdownGrantMs: dispatcher.SESSION_SHUTDOWN_HANDLER_TIMEOUT_MS,
    verify: () => verifyOhMyPiLifetime(dispatcher),
  },
  options:
    scenario === "disabled"
      ? { pullTools: [] }
      : scenario === "arguments-only" || matchingArgs
        ? { pullOutputChars: 0 }
        : {},
});

type Request = {
  tools?: { function: { name: string } }[];
  messages: { role: string; content: unknown; tool_call_id?: string }[];
};
const requests: Request[] = [];
const model = await startProvider((request: Request) => {
  // Capture runs without tools. Only the agent turn should consume the read.
  if (!request.tools?.length) return { content: "[]" };
  requests.push(request);
  if (requests.length > 1) return { content: "DELIVERY-DONE" };
  return {
    tool_calls: [
      {
        index: 0,
        id: "read-delivery",
        type: "function",
        function: {
          name: "read",
          arguments: JSON.stringify({ path: file }),
        },
      },
    ],
  };
});
using cleanup = { [Symbol.dispose]: model.close };
const { session } = await openSession(cwd, agentDir, model.baseUrl, {
  extensions: [memory, formatter],
});
try {
  await session.prompt("DELIVERY::turn inspect the requested file");
  assert.equal(requests.length, 2);
  assert.ok(requests[0].tools?.some(tool => tool.function.name === "memory_recall"));
  const toolMessages = requests[1].messages.filter((m) => m.role === "tool");
  assert.ok(toolMessages.length > 0);
  assert.deepEqual(toolMessages.map(m => m.tool_call_id), ["read-delivery"]);
  const delivered = JSON.stringify(toolMessages);
  assert.ok(delivered.includes(observation), delivered);
  const kept = scenario === "kept" || matchingArgs;
  assert.equal(placed, kept || clip);
  assert.equal(delivered.includes(FACT), kept);
  assert.equal(delivered.includes(sibling), mixed);
  assert.equal(delivered.includes(PULL_HEADER), kept || clip);
  if (clip) {
    const dropped = (await captureLagLines()).map(parseLine)
      .filter(row => row?.ev === "pull_undelivered");
    assert.deepEqual(dropped.map(row => [row?.tool, row?.stage, Number(row?.rows)]),
      [["read", "request", 1]]);
  }
  const credits = (await readRides()).filter((row) => row.src === "pull");
  assert.deepEqual(credits.map(row => row.mems), mixed ? [[siblingId]] : kept ? [[id]] : []);
  assert.ok(JSON.stringify(session.messages).includes("DELIVERY-DONE"));
} finally {
  await session.dispose();
}
console.log(`DELIVERY-PASS ${scenario}`);
