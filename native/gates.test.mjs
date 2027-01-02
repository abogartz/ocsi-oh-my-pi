import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

// The child took 10.5s on Windows and 10.7s on Linux under WSL.
// Keep the original 60s watchdog for SDK startup on shared runners.
test("real oh-my-pi tool errors preserve failed-to-passed gate evidence", async t => {
  const home = guest(t);
  const calls = [1, 0].map(exitCode => ({
    tool_calls: [{ index: 0, id: `gate-${exitCode}`, type: "function",
      function: { name: "bash", arguments: JSON.stringify({ command: "bun test", exitCode }) } }],
  }));
  const requests = [];
  const url = await provider(t, request => {
    requests.push(request);
    return calls.shift() ?? { content: "Recovered." };
  });
  const { stdout, stderr } = await run("SDK gate recovery", [
    "bun", "--no-install", join(import.meta.dirname, "gates-runner.ts"),
    home.cwd, home.agent, url,
  ], home, 60_000);
  assert.ok(stdout.includes("GATES-PASS"), stdout + stderr);
  assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  assert.equal(requests.length, 3);
  // Check each result the first time it reaches the model.
  const results = requests.slice(1).map(request => request.messages.at(-1));
  assert.ok(results.every(message => message.role === "tool"));
  assert.deepEqual(results.map(message => message.tool_call_id), ["gate-1", "gate-0"]);
  assert.deepEqual(results.map(message => JSON.stringify(message.content).includes("rebuild the project manifest")),
    [false, true]);
});
