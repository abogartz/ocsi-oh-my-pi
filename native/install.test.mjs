import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { guest } from "./guest.mjs";
import { run } from "./child.mjs";
import { provider } from "./provider.mjs";

test("README registry install offers memory_recall after restart", async t => {
  const home = guest(t);
  const cli = ["bun", "--no-install", join(import.meta.dirname, "../node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js")];
  const page = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const lines = page.split(/\r?\n/);
  const start = lines.indexOf("```sh");
  assert.ok(start >= 0, "Missing install block");
  // Accept only this registry command. Never execute README text as shell code.
  const command = lines[start + 1];
  assert.equal(command, "omp plugin install ocsi-oh-my-pi");
  assert.equal(lines[start + 2], "```");
  const args = command.split(" ").slice(1);
  // Initial cold install took 42s on Windows and 11s on Linux. Allow
  // registry retries. The restarted CLI used <2s on both platforms.
  await run("registry install", [...cli, ...args], home, 180_000);
  const tools = new Set();
  const baseUrl = await provider(t, request => {
    for (const tool of request.tools ?? []) tools.add(tool.function?.name);
    return { content: "INSTALL-DONE" };
  });
  const fixture = {
    api: "openai-completions", baseUrl, apiKey: "fake-key",
    models: [{ id: "scripted", name: "Scripted", reasoning: false,
      input: ["text"], contextWindow: 128000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  };
  writeFileSync(join(home.agent, "models.yml"), JSON.stringify({ providers: { fixture } }));
  writeFileSync(join(home.memory, "oh-my-pi.json"), JSON.stringify({ autoCapture: false }));
  const { stdout, stderr } = await run("installed CLI turn", [
    ...cli, "--offline", "--no-lsp", "--no-skills", "--no-rules", "--no-context-files", "--no-title", "--mode", "json",
    "--no-session", "--model", "fixture/scripted",
    "--system-prompt", "You are an AI agent.", "--print", "Confirm installation.",
  ], home, 90_000);
  assert.match(stdout, /INSTALL-DONE/, stderr);
  assert.ok(tools.has("memory_recall"), "Missing memory_recall: " + [...tools] + "\n" + stderr);
});
