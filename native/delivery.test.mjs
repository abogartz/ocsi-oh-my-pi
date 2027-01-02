import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";

// #42 measured up to 9.12s on Windows and 3.61s on Ubuntu for delivery.
// A local Windows child took 32s under load. Keep the original 90s
// per child to allow for contention on shared runners.
const allowance = 90_000;
for (const scenario of ["kept", "clipped", "mixed", "disabled", "arguments-only", "matching-arguments"]) {
  test(`real oh-my-pi contextual delivery: ${scenario}`, async t => {
    const home = guest(t);
    const { stdout, stderr } = await run("SDK delivery " + scenario, [
      "bun", "--no-install", join(import.meta.dirname, "delivery-runner.ts"),
      home.cwd, home.agent, scenario,
    ], home, allowance);
    assert.ok(stdout.includes(`DELIVERY-PASS ${scenario}`), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
  });
}
