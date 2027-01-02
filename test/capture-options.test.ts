import { test } from "node:test";
import assert from "node:assert/strict";
import { modelSampling, parseCaptureOptions } from "../src/capture-options.ts";

test("padded provider or model IDs warn once and cannot override an exact match", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const entries = parseCaptureOptions({
    "p/vendor/m": { temperature: 0 },
    " p/vendor/m": { temperature: 1 },
    "p /vendor/m": { temperature: 1 },
    "p/ vendor/m": { temperature: 1 },
    "p/vendor/m\t": { temperature: 1 },
  });
  assert.deepEqual([...entries], [["p/vendor/m", { temperature: 0 }]]);
  assert.equal(warn.mock.callCount(), 1);
});

test("one redacted shape warning keeps valid entries", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.equal(parseCaptureOptions(undefined).size, 0);
  assert.equal(warn.mock.callCount(), 0);
  const entries = parseCaptureOptions({
    secret: {},
    " /model": {},
    "p/ ": {},
    "p/x": [],
    "p/y": null,
    "p/vendor/id": { temperature: 0 },
  });
  assert.deepEqual([...entries], [["p/vendor/id", { temperature: 0 }]]);
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(String(warn.mock.calls[0].arguments), /secret/);
  assert.equal(parseCaptureOptions([]).size, 0);
  assert.equal(warn.mock.callCount(), 2);
});

test("only supported efforts reach the SDK and the lock always wins", () => {
  const model = {
    api: "openai-completions",
    reasoning: true,
    thinking: { efforts: ["low", "high"] },
  };
  const fields = { reasoning_effort: "low", temperature: "0", arbitrary: true };
  assert.deepEqual(modelSampling(model, fields, {}), { reasoning: "low" });
  assert.deepEqual(modelSampling(model, { reasoning_effort: "max" }, {}), {});
  assert.deepEqual(
    modelSampling(model, fields, { disableReasoning: true }),
    {},
  );
  assert.deepEqual(
    modelSampling(model, { reasoning_effort: "none" }, { reasoning: "high" }),
    {},
  );
  assert.deepEqual(
    modelSampling({ api: "unknown" }, { temperature: 1 }, {}),
    {},
  );
});

test("budget zero preserves SDK siblings across Google payload shapes", () => {
  const model = {
    api: "google-vertex",
    provider: "google",
    id: "test",
    reasoning: true,
    thinking: { mode: "budget" },
  };
  const fields = { "generationConfig.thinkingConfig.thinkingBudget": 0 };
  const config = {
    topK: 9,
    thinkingConfig: { includeThoughts: true, thinkingBudget: 1024 },
  };
  const updated = {
    topK: 9,
    thinkingConfig: { includeThoughts: true, thinkingBudget: 0 },
  };
  const hook = modelSampling(model, fields, {}).onPayload!;
  for (const api of [
    "google-generative-ai",
    "google-vertex",
    "google-gemini-cli",
  ]) {
    const google = { ...model, api };
    const positive = { "generationConfig.thinkingConfig.thinkingBudget": 512 };
    assert.equal(
      modelSampling(google, positive, { disableReasoning: true }).onPayload,
      undefined,
    );
    assert.equal(
      modelSampling(google, fields, { reasoning: "high" }).onPayload,
      undefined,
    );
    assert.ok(modelSampling(google, fields, { temperature: 0 }).onPayload);
  }
  assert.deepEqual(hook({ config, contents: [] }), {
    config: updated,
    contents: [],
  });
  assert.equal(config.thinkingConfig.thinkingBudget, 1024);
  assert.equal(hook({ config }, { ...model, id: "different" }), undefined);
  assert.equal(
    hook({ config: { thinkingConfig: { thinkingLevel: "LOW" } } }),
    undefined,
  );
  const cli = modelSampling(
    { ...model, api: "google-gemini-cli" },
    fields,
    {},
  ).onPayload!;
  assert.deepEqual(
    cli({ request: { generationConfig: config }, project: "test" }),
    { request: { generationConfig: updated }, project: "test" },
  );
  const off = modelSampling({ ...model, api: "google-gemini-cli" }, fields, {
    disableReasoning: true,
  }).onPayload;
  assert.ok(off);
  assert.deepEqual(off({ request: { generationConfig: { topK: 9 } } }), {
    request: {
      generationConfig: { topK: 9, thinkingConfig: { thinkingBudget: 0 } },
    },
  });
  for (const thinking of [
    { mode: "google-level" },
    { mode: "budget", requiresEffort: true },
  ])
    assert.deepEqual(modelSampling({ ...model, thinking }, fields, {}), {});
});
