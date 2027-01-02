import { createServer } from "node:http";
import { once } from "node:events";

// Minimal OpenAI-compatible fixture for the pinned host. Exercise real
// tool serialization without sending a prompt to a paid provider.
export async function provider(t, respond) {
  const model = await startProvider(respond);
  t.after(model.close);
  return model.baseUrl;
}

export async function startProvider(respond, onCompact) {
  const server = createServer(async (req, res) => {
    // Count attempts even if cancellation interrupts the request body.
    const compact = req.url === "/v1/responses/compact";
    if (compact) onCompact?.();
    let body = "";
    try {
      for await (const chunk of req) body += chunk;
    } catch (error) {
      // A failing child may disconnect halfway through its request.
      // Let the supervisor report its status and captured diagnostics.
      if (!req.complete && error.code === "ECONNRESET") return;
      res.destroy(error);
      return;
    }
    // This chat-completions fixture has no server-side compaction API.
    // Let the SDK fall back to its own summarizer, as in the engine tests.
    if (compact) {
      res.writeHead(404);
      res.end();
      return;
    }
    const request = JSON.parse(body);
    const { usage, ...reply } = await respond(request);
    if (res.destroyed) return; // Shutdown can cancel a held capture request.
    const finish_reason = reply.tool_calls ? "tool_calls" : "stop";
    const meta = { id: "chatcmpl-fixture", model: "scripted", created: 1 };
    if (!request.stream) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ...meta, object: "chat.completion", usage,
        choices: [{ index: 0, message: { role: "assistant", ...reply }, finish_reason }] }));
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    function send(choices, cumulative) {
      res.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices, usage: cumulative }) + "\n\n");
    }
    // Repeat the same cumulative usage on the text delta and final frame.
    send([{ index: 0, delta: { role: "assistant", ...reply }, finish_reason: null }], usage);
    send([{ index: 0, delta: {}, finish_reason }]);
    if (usage) send([], usage);
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    close() { server.close(); server.closeAllConnections(); },
  };
}
