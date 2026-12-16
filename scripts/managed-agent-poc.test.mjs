import { describe, expect, it } from "vitest";
import { agentEvents } from "../lib/managed-agent-events.mjs";

function fromChunks(bytes, size = 1) {
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += size) controller.enqueue(bytes.slice(offset, offset + size));
      controller.close();
    },
  });
}

async function collect(stream) {
  const result = [];
  for await (const event of agentEvents(stream)) result.push(event);
  return result;
}

describe("managed Agents SSE probe", () => {
  it("handles UTF-8 splits, CRLF, multiple data lines and keepalives", async () => {
    const bytes = new TextEncoder().encode(': keepalive\r\n\r\nevent: update\r\ndata: {"delta":\r\ndata: "20 m² de pintura"}\r\n\r\ndata: {"type":"completed"}\n\ndata: [DONE]\n\n');
    expect(await collect(fromChunks(bytes))).toEqual([{ delta: "20 m² de pintura" }, { type: "completed" }]);
  });

  it("releases the connection if the consumer stops after the terminal event", async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('data: {"type":"completed"}\n\n')); },
      cancel() { cancelled = true; },
    });
    for await (const event of agentEvents(stream)) {
      expect(event).toEqual({ type: "completed" });
      break;
    }
    expect(cancelled).toBe(true);
  });
});
