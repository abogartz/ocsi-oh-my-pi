import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";

for (const scenario of [
  "tree", "branch", "switch", "compact", "compact-override",
  "compact-cancelled", "compact-disabled", "compact-shutdown-answered",
  "compact-shutdown-unanswered",
]) {
  test("Oh My Pi capture boundary: " + scenario, async t => {
    const home = guest(t);
    const { stdout, stderr } = await run("SDK capture boundary " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "capture-boundaries-runner.ts"),
      home.cwd, home.agent, scenario,
    ], home, 45_000);
    assert.ok(stdout.includes("BOUNDARY-PASS " + scenario), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  });
}
