import { getBundledModel } from "@oh-my-pi/pi-catalog";
import { createOhMyPiMemory } from "../../src/extension.ts";

const [, , trigger, baseUrl] = process.argv;
if (new URL(baseUrl).hostname !== "127.0.0.1") throw new Error("Loopback only");
const events = new Map<string, Function>();
const messages = [
  {
    role: "user",
    content:
      "Remember that the archive job keeps fourteen days of tarballs in the nightly backup directory. Use the batch importer in staging first and run the verification script before the regular deployment starts.",
  },
  {
    role: "assistant",
    content:
      "I verified the archive procedure for staging and confirmed the import succeeded.",
  },
];
const ctx = {
  cwd: process.cwd(),
  mode: "print",
  model: { ...getBundledModel("google", "gemini-2.5-flash")!, baseUrl },
  sessionManager: { getSessionId: () => trigger, getEntries: () => [] },
  modelRegistry: { resolver: () => "test-key", find: () => undefined },
};
await createOhMyPiMemory({
  captureLifetime: {
    shutdownGrantMs: 30000,
    verify: async () => ({ shutdownGrantMs: 30000 }),
  },
})({
  on(name, handler) {
    events.set(name, handler);
  },
  registerTool() {},
});
const emit = (name: string, data = {}) => events.get(name)!(data, ctx);
await emit("session_start");
try {
  if (trigger === "session_compact") {
    await emit("session_before_compact", {
      preparation: { messagesToSummarize: messages, turnPrefixMessages: [] },
      signal: new AbortController().signal,
    });
    ctx.model = { ...ctx.model, id: "changed" };
  }
  await emit(trigger, { messages });
} finally {
  await emit("session_shutdown");
}
