import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const chat = vi.hoisted(() => ({ enabled: vi.fn(), access: vi.fn(), list: vi.fn(), read: vi.fn(), readDraft: vi.fn(), start: vi.fn() }));
vi.mock("../../../lib/managed-chat", async (load) => ({
  ...(await load<typeof import("../../../lib/managed-chat")>()), managedChatEnabled: chat.enabled, managedChatAccess: chat.access,
  listManagedChats: chat.list, readManagedChat: chat.read, readManagedOriginalsDraft: chat.readDraft, startManagedChat: chat.start,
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
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("managed chat route", () => {
  it("fails closed when disabled or not authorized, without looking up receipts", async () => {
    chat.enabled.mockReturnValueOnce(false);
    expect((await GET(new Request(url, { headers }))).status).toBe(404);
    chat.access.mockResolvedValueOnce(false);
    expect((await GET(new Request(`${url}?chat=${chatId}&stream=${jobId}`, { headers }))).status).toBe(403);
    expect(chat.list).not.toHaveBeenCalled();
    expect(chat.read).not.toHaveBeenCalled();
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

  it("disables raw model output even for authorized clients with old bundles", async () => {
    const response = await GET(new Request(`${url}?chat=${chatId}&stream=${jobId}`, { headers }));
    expect(response.status).toBe(410);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "stream_unavailable" });
    expect(chat.read).not.toHaveBeenCalled();
  });

  it("returns a draft only for the authenticated QA scope and never via regular history or streaming", async () => {
    const draftUrl = `${url}?chat=${chatId}&draft=${jobId}`;
    expect((await GET(new Request(draftUrl, { headers }))).status).toBe(404);
    expect(chat.readDraft).not.toHaveBeenCalled();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
    vi.stubEnv("MANAGED_ORIGINALS_QA_ACCOUNT", headers["X-Budget-Account"]);
    chat.access.mockResolvedValueOnce(false);
    expect((await GET(new Request(draftUrl, { headers }))).status).toBe(403);
    expect((await GET(new Request(`${url}?chat=${chatId}&draft=invalid`, { headers }))).status).toBe(400);
    expect((await GET(new Request(`${draftUrl}&stream=1`, { headers }))).status).toBe(410);
    expect(chat.readDraft).not.toHaveBeenCalled();
    chat.readDraft.mockResolvedValueOnce({ id: jobId });
    const response = await GET(new Request(draftUrl, { headers }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ draft: { id: jobId } });
    expect(chat.readDraft).toHaveBeenCalledWith({ userId: headers["X-Budget-User"], accountId: headers["X-Budget-Account"] }, chatId, jobId);
    expect(chat.read).not.toHaveBeenCalled();
  });

  it("does not admit an attached original unless explicitly enabled", async () => {
    chat.list.mockResolvedValue([]);
    const list = await GET(new Request(url, { headers }));
    expect(await list.json()).toEqual({ chats: [], attachments: false });
    const body = new FormData();
    body.set("chatId", chatId);
    body.set("turnId", jobId);
    body.set("message", "Revisa este presupuesto");
    body.set("locale", "es");
    body.set("files", new File(["fixture"], "fixture.pdf", { type: "application/pdf" }));
    const response = await POST(new Request(url, { method: "POST", headers: { ...headers, Origin: origin }, body }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ status: "attachments_disabled" });
    expect(chat.start).not.toHaveBeenCalled();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
    vi.stubEnv("MANAGED_ORIGINALS_QA_ACCOUNT", headers["X-Budget-Account"]);
    expect(await (await GET(new Request(url, { headers }))).json()).toEqual({ chats: [], attachments: true, attachmentsNewChatOnly: true });
    const anotherAccount = { ...headers, "X-Budget-Account": "f0000000-0000-4000-8000-000000000087" };
    expect(await (await GET(new Request(url, { headers: anotherAccount }))).json()).toEqual({ chats: [], attachments: false });
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    expect(await (await GET(new Request(url, { headers }))).json()).toEqual({ chats: [], attachments: false });
  });

  it.each(["production", "preview"])("blocks hosted uploads (%s) even with stale beta and native flags", async (host) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", host);
    vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
    vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNTS", headers["X-Budget-Account"]);
    vi.stubEnv("MANAGED_ORIGINALS_BETA_ACCOUNTS", headers["X-Budget-Account"]);
    vi.stubEnv("MANAGED_ORIGINALS_QA_ACCOUNT", headers["X-Budget-Account"]);
    chat.list.mockResolvedValue([]);
    expect(await (await GET(new Request(url, { headers }))).json()).toEqual({ chats: [], attachments: false });
    const body = new FormData();
    body.set("chatId", chatId);
    body.set("turnId", jobId);
    body.set("message", "Revisa este presupuesto");
    body.set("locale", "es");
    body.set("files", new File(["fixture"], "fixture.pdf", { type: "application/pdf" }));
    expect(await (await POST(new Request(url, { method: "POST", headers: { ...headers, Origin: origin }, body }))).json()).toEqual({ status: "attachments_disabled" });
    expect(chat.start).not.toHaveBeenCalled();
  });

  it("rejects explicit programming requests before validating originals or starting a turn", async () => {
    const body = new FormData();
    body.set("chatId", chatId);
    body.set("turnId", jobId);
    body.set("message", "Escríbeme un programa en Python que imprima hola");
    body.set("locale", "es");
    body.set("files", new File(["not a PDF"], "fixture.pdf", { type: "application/pdf" }));
    const response = await POST(new Request(url, { method: "POST", headers: { ...headers, Origin: origin }, body }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: "outside_scope" });
    expect(chat.start).not.toHaveBeenCalled();
  });
});
