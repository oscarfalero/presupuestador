import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAssistantAttachment, uploadAssistantAttachment } from "../../../lib/assistant-attachments";
import { assistantAccess } from "../../../lib/budget-assistant";
import { maxAttachmentBytes } from "../../../lib/attachment-file";
import { GET, POST } from "./route";

vi.mock("../../../lib/assistant-attachments", () => ({ readAssistantAttachment: vi.fn(), uploadAssistantAttachment: vi.fn() }));
vi.mock("../../../lib/budget-assistant", () => ({ assistantAccess: vi.fn() }));
const upload = vi.mocked(uploadAssistantAttachment);
const access = vi.mocked(assistantAccess);
const read = vi.mocked(readAssistantAttachment);
const userId = "a0000000-0000-4000-8000-000000000072";
const accountId = "b0000000-0000-4000-8000-000000000072";
const requestId = "c0000000-0000-4000-8000-000000000072";
const origin = "http://localhost:3003";
const url = `${origin}/api/budget-attachments`;
const scope = { userId, accountId };
const headers = { "X-Budget-User": userId, "X-Budget-Account": accountId };

function uploadRequest(body: BodyInit, extra: Record<string, string> = {}) {
  return new Request(url, { method: "POST", body, headers: { ...headers, Origin: origin,
    "Idempotency-Key": requestId, "X-Attachment-Name": "Medici%C3%B3n.pdf", ...extra } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("BUDGET_ASSISTANT_ATTACHMENTS", "1");
  access.mockResolvedValue({ account: { ...scope, role: "owner" }, demo: true, connected: true, client: {} } as NonNullable<Awaited<ReturnType<typeof assistantAccess>>>);
});

afterEach(() => vi.unstubAllEnvs());

describe("private attachments route", () => {
  it("requires same origin and pilot authorization", async () => {
    expect((await POST(uploadRequest("test", { Origin: "http://other.example.test" }))).status).toBe(403);
    expect(access).not.toHaveBeenCalled();
    access.mockResolvedValueOnce(null);
    expect((await POST(uploadRequest("test"))).status).toBe(403);
    expect(upload).not.toHaveBeenCalled();
  });

  it("bounds the actual request body, even if Content-Length is absent or misleading", async () => {
    expect((await POST(uploadRequest(new Uint8Array(maxAttachmentBytes + 1), { "Content-Length": "1" }))).status).toBe(413);
    expect(upload).not.toHaveBeenCalled();
  });

  it("passes the decoded label, authenticated scope and idempotency key and doesn't cache the result", async () => {
    upload.mockResolvedValue({ status: "queued", id: requestId });
    const response = await POST(uploadRequest("%PDF-1.7\n%%EOF"));
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "queued", id: requestId });
    expect(upload).toHaveBeenCalledWith(scope, requestId, "Medición.pdf", Buffer.from("%PDF-1.7\n%%EOF"));
  });

  it("returns only scoped metadata for polling", async () => {
    read.mockResolvedValue({ status: "not_found" });
    expect((await GET(new Request(`${url}?id=${requestId}`, { headers }))).status).toBe(404);
    expect(read).toHaveBeenCalledWith(scope, requestId, false);
    expect((await GET(new Request(`${url}?id=${requestId}&evidence=1`, { headers }))).status).toBe(404);
    expect(read).toHaveBeenLastCalledWith(scope, requestId, true);
  });
});
