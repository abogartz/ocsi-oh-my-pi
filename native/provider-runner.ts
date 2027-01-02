import assert from "node:assert/strict";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@oh-my-pi/pi-ai";
import type { ExtensionFactory } from "@oh-my-pi/pi-coding-agent";
import { openSession } from "./session.ts";
import { readEvidenceLog } from "./evidence.ts";
import { awaitCapture } from "./await-capture.ts";
import { loadAll } from "../node_modules/opencode-self-improvement/src/store/files/load.ts";

const [cwd, agentDir, baseUrl, extensionPath, scenario] =
  process.argv.slice(2);
const fact = "The nightly archive job keeps fourteen days of tarballs.";
const secret = "opaqueFixtureCredential7f35a19cd2b64801";
const called = Promise.withResolvers<void>();
let calls = 0;
const provider: ExtensionFactory = (pi) => {
  pi.registerProvider("capture-fixture", {
    baseUrl: "https://unused.invalid",
    apiKey: secret,
    api: "capture-fixture-api",
    models: [
      {
        id: "capture",
        name: "Capture",
        input: ["text"],
        reasoning: false,
        contextWindow: 128000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context) {
      console.log("PROVIDER-STAGE completion");
      calls++;
      assert.equal(model.id, "capture");
      assert.equal(context.messages.length, 1);
      assert.equal(context.messages[0].role, "user");
      assert.deepEqual(context.tools, []);
      assert.ok(JSON.stringify(context.messages[0]).includes(fact));
      if (scenario === "throw") {
        called.resolve();
        throw new Error(`Provider transport rejected ${secret}`);
      }
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [
          {
            type: "text",
            text: JSON.stringify([
              {
                type: "context",
                scope: "batch",
                content: fact,
                status: "settled",
              },
            ]),
          },
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: scenario === "error" ? "error" : "stop",
        errorMessage:
          scenario === "error"
            ? `Capture provider rejected ${secret}`
            : undefined,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      stream.end(message);
      called.resolve();
      return stream;
    },
  });
};
await Bun.write(
  process.env.OMP_MEMORY_CONFIG!,
  JSON.stringify({ captureModel: "capture-fixture/capture" }),
);
await Bun.write(join(cwd, "archive.txt"), fact);
console.log("PROVIDER-STAGE opening session");
const { session } = await openSession(cwd, agentDir, baseUrl, {
  extensions: [provider],
  extensionPath,
});
try {
  console.log("PROVIDER-STAGE prompting");
  await session.prompt(
    `PROVIDER::turn We finished the archive change. Remember that ${fact} The batch importer respects the staging rate limit per key, which matters while wiring the importer tooling.`,
  );
  console.log("PROVIDER-STAGE waiting for capture");
  await called.promise;
  await awaitCapture(process.env.OPENCODE_MEMORY_DIR!);
  console.log("PROVIDER-STAGE disposing");
  await session.dispose();
  assert.equal(calls, 1);
  assert.deepEqual(
    (await loadAll()).map((row) => row.content),
    scenario === "error" || scenario === "throw" ? [] : [fact],
  );
  if (scenario === "error" || scenario === "throw") {
    // The engine records the same sanitized reason for both unclassified failures.
    const events = readEvidenceLog().filter(row =>
      row.ev === "auto_capture_start" || row.ev === "auto_capture_refused" || row.ev === "auto_capture_finish",
    );
    assert.deepEqual(events.map(row => row.ev), [
      "auto_capture_start", "auto_capture_refused", "auto_capture_finish",
    ]);
    const [start, refused, finish] = events;
    assert.equal(start.model, "capture-fixture/capture");
    assert.ok(start.pass);
    for (const row of [refused, finish]) {
      assert.equal(row.pass, start.pass);
      assert.equal(row.reason, "capture_threw");
    }
  }
  console.log(`PROVIDER-PASS ${scenario}`);
} finally {
  await session.dispose();
}
