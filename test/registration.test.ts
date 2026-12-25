import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { MemoryTool } from "opencode-self-improvement/host";
import { ohMyPiCapabilities } from "../src/capabilities.ts";
import type { OmpContext, OmpTool } from "../src/context.ts";

type Registration = Pick<OmpTool, "name" | "description" | "parameters">;
type Definition = Pick<MemoryTool, "description" | "input">;

function checkRegistration(tool: Registration, expected: Definition) {
  assert.equal(
    tool.description,
    expected.description,
    `${tool.name} description`,
  );
  assert.deepEqual(tool.parameters, expected.input, `${tool.name} schema`);
}

test("oh-my-pi registers every shared tool with its exact description and schema", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "omp-tools-"));
  const env = process.env;
  process.env = { ...env, OPENCODE_MEMORY_DIR: root };
  delete process.env.OMP_MEMORY_CONFIG;
  t.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });

  // Collect the definitions independently, before the adapter maps them to SDK fields.
  const { setupMemory } = await import("opencode-self-improvement/host");
  const expected = new Map<string, Definition>();
  const runtime = await setupMemory(
    {
      harness: "oh-my-pi",
      apiVersion: "0.1.0",
      capabilities: ohMyPiCapabilities,
      tools: {
        directories: {},
        async registerTools(register) {
          register({
            add({ name, description, input }) {
              expected.set(name, {
                description,
                input: structuredClone(input),
              });
            },
          });
        },
      },
      lifecycle: {
        async register() {
          return { async dispose() {} };
        },
      },
      capture: { subscribedEvents: [] },
    },
    { options: { autoCapture: false } },
  );
  await runtime.dispose();

  const { createOhMyPiMemory } = await import("../src/extension.ts");
  const registered: Registration[] = [];
  type Shutdown = (event: unknown, ctx: OmpContext) => Promise<void>;
  let shutdown: Shutdown | undefined;
  await createOhMyPiMemory({ options: { autoCapture: false } })({
    registerTool({ name, description, parameters }) {
      registered.push({
        name,
        description,
        parameters: structuredClone(parameters),
      });
    },
    on(event, handler) {
      if (event === "session_shutdown") shutdown = handler as Shutdown;
    },
  });
  assert.ok(shutdown);
  await shutdown(
    {},
    { cwd: root, sessionManager: { getSessionId: () => "test" } },
  );

  assert.equal(expected.size, 14);
  assert.deepEqual(
    registered.map((tool) => tool.name).sort(),
    [...expected.keys()].sort(),
  );
  for (const tool of registered)
    checkRegistration(tool, expected.get(tool.name)!);

  const first = registered[0];
  const original = expected.get(first.name)!;
  assert.throws(
    () => checkRegistration({ ...first, description: first.name }, original),
    {
      code: "ERR_ASSERTION",
      actual: first.name,
      expected: original.description,
    },
  );
});
