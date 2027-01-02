import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { OmpAPI, OmpContext, OmpEvents } from "../src/context.ts";

// Drive the adapter's registered hook and observe exactly what core receives.
// No model, user configuration or real memory store is needed.
const afterTool = mock.fn(async (_event: { args: unknown }) => {});
function stubModule(name: string, exports: object) {
  const options = { cache: true, exports };
  mock.module(name, options);
}
stubModule("../src/config.ts", { memoryOptions: () => ({ autoCapture: false }) });
stubModule("opencode-self-improvement/host", {
  ...(await import("opencode-self-improvement/host")),
  setupMemory(host: { lifecycle: { register(handlers: object): unknown } }) {
    return host.lifecycle.register({ identity() {}, afterTool });
  },
});
const { createOhMyPiMemory } = await import("../src/extension.ts");
type ResultHandler = (event: OmpEvents["tool_result"], ctx: OmpContext) => Promise<unknown>;
let result: ResultHandler;
const api: OmpAPI = {
  registerTool() {},
  on(name, handler) {
    if (name === "tool_result") result = handler as ResultHandler;
  },
};
await createOhMyPiMemory()(api);

async function sent(toolName: string, path: unknown, details: unknown) {
  const input = Object.freeze({ path, other: true });
  const event: OmpEvents["tool_result"] = {
    toolName, input, details, toolCallId: "read-1", isError: false, content: [],
  };
  const before = afterTool.mock.callCount();
  await result(event, {
    cwd: process.cwd(),
    sessionManager: { getSessionId: () => "session" },
  });
  assert.equal(afterTool.mock.callCount(), before + 1);
  assert.equal(event.input, input);
  return afterTool.mock.calls[before].arguments[0].args;
}

function source(value: unknown, type = "path") {
  return { fileSize: 2048, rowPrefixes: true, meta: { source: { type, value } } };
}

test("successful Windows reads use the host-confirmed file for memory", async () => {
  for (const file of ["C:/one, two and three/src/pricing.ts", "d:\\repo\\src\\pricing.ts"]) {
    for (const suffix of [
      "50-60", "55", "50-", "50+10", "-60", "50-55,58-60",
      "raw:50-60", "L50-L60:raw", "50..60",
      "1-30,:-30", "20:40,85:100", "1-3:raw,9:raw", "raw:5,raw:9-12", "raw:1:raw,9",
    ]) {
      assert.deepEqual(await sent("read", file + ":" + suffix, source(file)),
        { path: file, other: true }, suffix);
    }
  }
});

test("keep numeric archive member names even when OMP reports the archive as the source", async () => {
  for (const file of [
    "C:/repo/src/a.tar", "d:\\repo\\a.zip", "C:/repo/a.TAR.GZ",
    "C:/repo/a.whl", "C:/repo/a.7z", "C:/repo/a.lib",
  ]) {
    const details = {
      resolvedPath: file, totalLines: 1, rowPrefixes: false,
      meta: { ...source(file).meta, pagedSource: true },
    };
    for (const member of ["55", "1-2", "notes.txt"]) {
      const path = file + ":" + member;
      assert.deepEqual(await sent("read", path, details), { path, other: true });
    }
  }
});

test("editor buffers, notebooks and converted documents resolve ranges without a byte count", async () => {
  for (const name of ["pricing.ts", "notes.ipynb", "report.pdf", "table.docx", "Makefile"]) {
    const file = "C:/repo/data.tar/" + name;
    const details = { resolvedPath: file, rowPrefixes: true, meta: source(file).meta };
    for (const suffix of ["2", "50-60", "50-55,58-60"]) {
      assert.deepEqual(await sent("read", file + ":" + suffix, details),
        { path: file, other: true });
    }
    assert.deepEqual(await sent("read", file + ":2", { ...details, resolvedPath: "C:/other" }),
      { path: file + ":2", other: true });
  }
});

test("require a valid byte count or a matching in-memory path", async () => {
  const file = "C:/repo/plain.txt";
  const path = file + ":55";
  for (const fileSize of [undefined, null, "55", -1, 1.5, NaN, Infinity]) {
    assert.deepEqual(await sent("read", path, { ...source(file), fileSize }),
      { path, other: true });
  }
  assert.deepEqual(await sent("read", path, { ...source(file), fileSize: 0 }),
    { path: file, other: true });
  // OMP also reads plain text files with an archive extension (e.g. SPICE models).
  const model = "C:/repo/model.lib";
  assert.deepEqual(await sent("read", model + ":55", source(model)),
    { path: model, other: true });
});

test("distinguish SQLite tables and rows from raw text lines", async () => {
  for (const file of ["C:/repo/data.db", "C:/repo/store"]) {
    const details = { resolvedPath: file, meta: source(file).meta };
    for (const path of [file + ":raw:55", file + ":2026"]) {
      assert.deepEqual(await sent("read", path, details), { path, other: true });
    }
    const raw = { ...source(file), rowPrefixes: false, raw: true };
    assert.deepEqual(await sent("read", file + ":raw:55", raw),
      { path: file, other: true });
  }
});

test("keep a video frame index even when the host confirms the path", async () => {
  const file = "C:/repo/clip.mp4";
  const path = file + ":55";
  const details = { meta: source(file).meta, resolvedPath: file, fileSize: 4096, contentType: "video/mp4" };
  assert.deepEqual(await sent("read", path, details), { path, other: true });
});

test("keep literal paths, other tools and unconfirmed selectors intact", async () => {
  const file = "C:/one, two and three/src/pricing.ts";
  const path = file + ":50-60";
  for (const details of [
    undefined, { rowPrefixes: true, meta: null }, source(null), source(42), source("C"),
    { meta: source(file).meta }, { ...source(file), rowPrefixes: "false" },
    source(path), source(file, "url"), source("C:/other/src/pricing.ts"),
  ]) {
    assert.deepEqual(await sent("read", path, details), { path, other: true });
  }
  assert.deepEqual(await sent("grep", path, source(file)), { path, other: true });
  for (const literal of [
    file, file + ":img", file + ":50-60.bak", file + ":12:5",
    file + ":1-3,:9.bak", file + ":raw:1:raw", file + ":raw", file + ":conflicts", undefined,
  ]) {
    assert.deepEqual(await sent("read", literal, source(file)),
      { path: literal, other: true });
  }
  for (const base of ["src/pricing.ts", "/tmp/src/pricing.ts", "https://host/src/pricing.ts"]) {
    const other = base + ":50-60";
    assert.deepEqual(await sent("read", other, source(base)), { path: other, other: true });
  }
});
