import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { run } from "./child.mjs";
import { guest } from "./guest.mjs";
import { provider } from "./provider.mjs";

// #42 recorded up to 13.37s on Windows and 6.97s on Ubuntu for both
// phases combined. The first Windows runs reached 10.05s to write and
// 6.37s to resume. The original 90s per child leaves over 8x for slow CI.
const allowance = 90_000;
test("real oh-my-pi usage survives streaming, cancelled preparation and process restart without double counting", async t => {
  const home = guest(t);
  const streams = [];
  const url = await provider(t, request => {
    const [input, read, write, output, reasoning] = [
      [111, 5, 2, 20, 4], [111, 7, 3, 24, 2], [78, 8, 1, 16, 1],
    ][streams.length] ?? [0, 0, 0, 0, 0];
    streams.push(request.stream);
    return {
      content: "USAGE-DONE",
      usage: {
        prompt_tokens: input + read + write,
        prompt_tokens_details: { cached_tokens: read, cache_write_tokens: write },
        completion_tokens: output + reasoning,
        completion_tokens_details: { reasoning_tokens: reasoning },
        total_tokens: input + read + write + output + reasoning,
      },
    };
  });
  for (const phase of ["write", "resume"]) {
    const { stdout, stderr } = await run("SDK usage " + phase, [
      "bun", "--no-install", join(import.meta.dirname, "usage-runner.ts"),
      home.cwd, home.agent, url, phase,
    ], home, allowance);
    assert.ok(stdout.includes(`USAGE-PASS ${phase}`), stdout + stderr);
    assert.doesNotMatch(stderr, /extension runtime error|hook failed/i);
    assert.deepEqual(streams, phase === "write" ? [true, true] : [true, true, true]);
  }
});
