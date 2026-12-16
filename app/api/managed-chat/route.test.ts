import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const chat = vi.hoisted(() => ({ enabled: vi.fn(), access: vi.fn(), list: vi.fn(), read: vi.fn(), start: vi.fn(), stream: vi.fn() }));
vi.mock("../../../lib/managed-chat", async (load) => ({
  ...(await load<typeof import("../../../lib/managed-chat")>()), managedChatEnabled: chat.enabled, managedChatAccess: chat.access,
  listManagedChats: chat.list, readManagedChat: chat.read, startManagedChat: chat.start, streamManagedChat: chat.stream,
}));
vi.mock("server-only", () => ({}));
const origin = "http://127.0.0.1:3005";
const url = `${origin}/api/managed-chat`;
const headers = { "X-Budget-User": "a0000000-0000-4000-8000-000000000087", "X-Budget-Account": "b0000000-0000-4000-8000-000000000087" };
const chatId = "c0000000-0000-4000-8000-000000000087";
const jobId = "d0000000-0000-4000-8000-000000000087";

beforeEach(() => {
  vi.resetAllMocks();
  chat.enabled.mockReturnValue(true);
  chat.access.mockResolvedValue(true);
});

describe("managed chat route", () => {
  it("fails closed when disabled or not authorized, without looking up receipts", async () => {
    chat.enabled.mockReturnValueOnce(false);
    expect((await GET(new Request(url, { headers }))).status).toBe(404);
    chat.access.mockResolvedValueOnce(false);
    expect((await GET(new Request(`${url}?chat=${chatId}&stream=${jobId}`, { headers }))).status).toBe(403);
    expect(chat.list).not.toHaveBeenCalled();
    expect(chat.read).not.toHaveBeenCalled();
    expect(chat.stream).not.toHaveBeenCalled();
  });

  it("rejects cross-origin submissions and messages beyond the limit", async () => {
    const request = (source: string, message: string) => {
      const body = new FormData();
      body.set("chatId", chatId);
      body.set("turnId", jobId);
      body.set("message", message);
      body.set("locale", "es");
      return new Request(url, { method: "POST", headers: { ...headers, Origin: source }, body });
    };
    expect((await POST(request("http://localhost:3006", "Prueba"))).status).toBe(403);
    expect((await POST(request(origin, "a".repeat(2001)))).status).toBe(400);
    expect(chat.start).not.toHaveBeenCalled();
  });

  it("forwards multiple public text deltas without sending internal events", async () => {
    const parts = ["Revisando ", "PDF"].map((delta) => ({ type: "agent.session.turn.output_text.delta",
      item_id: "m_1", content_index: 0, delta }));
    chat.stream.mockResolvedValue(new Response([
      { type: "internal", secret: "not public" }, ...parts,
      { type: "agent.session.turn.completed", turn: { subagent_id: null } },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")));
    const response = await GET(new Request(`${url}?chat=${chatId}&stream=${jobId}`, { headers }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.text()).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { part: "m_1:0", delta: true, text: "Revisando " }, { part: "m_1:0", delta: true, text: "PDF" },
    ]);
  });
});
