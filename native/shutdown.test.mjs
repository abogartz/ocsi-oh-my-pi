import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { guest } from "./guest.mjs";
import { run } from "./child.mjs";
import { provider } from "./provider.mjs";

// Historical Windows CI (#2, core #644) took 28.2s and exceeded 30s
// on degraded runners. Retain the measured 90s bound (~3x 28.2s).
const allowance = 90_000;
for (const scenario of ["answered", "unanswered", "request-timeout", "short-grant", "false-grant"]) {
  test("default capture respects real SDK shutdown: " + scenario, async t => {
    const home = guest(t);
    const agentReplies = [
      { tool_calls: [{ index: 0, id: "read-archive", type: "function",
        function: { name: "read", arguments: JSON.stringify({
          path: join(home.cwd, "archive.txt"),
        }) } }] },
      { content: "Verified the archive policy." },
    ];
    const capture = { content: JSON.stringify([{
      type: "context", scope: "batch", status: "settled",
      content: "The nightly archive job keeps fourteen days of tarballs.",
    }]) };
    const url = await provider(t, request => {
      if (request.tools?.length) return agentReplies.shift() ?? { content: "Done." };
      return JSON.stringify(request.messages).includes("You mine one coding-agent session transcript")
        ? capture : { content: "[]" };
    });
    const { stdout, stderr } = await run("SDK shutdown " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "shutdown-runner.ts"),
      home.cwd, home.agent, url, join(import.meta.dirname, "../src/extension.ts"), scenario,
    ], home, allowance);
    assert.ok(stdout.includes("CAPTURE-SHUTDOWN-PASS " + scenario), stdout + stderr);
    assert.ok(!stderr.includes("timed out"), stderr);
  });
}
