import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), enabled: vi.fn(), list: vi.fn(), update: vi.fn() }));
vi.mock("../../../lib/account-context", () => ({ resolveAccountContext: mocks.resolve }));
vi.mock("../../../lib/assistant-quote-context", () => ({ assistantQuoteContextEnabled: mocks.enabled,
  listQuoteContext: mocks.list, updateQuoteContext: mocks.update }));

import { GET, POST } from "./route";

const origin = "http://127.0.0.1:3005";
const scope = { accountId: "account", userId: "owner", role: "owner" };
const mutation = { topic: "margin", action: "set", value: { markupOnCostPercent: 12.5 }, expectedVersion: 0 };
const post = (body: unknown, from = origin) => new Request(`${origin}/api/assistant-quote-context`, { method: "POST",
  headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.resolve.mockResolvedValue(scope);
});

describe("assistant quote context API", () => {
  it("keeps disabled and unauthenticated requests out of the store", async () => {
    mocks.enabled.mockReturnValueOnce(false);
    expect((await GET()).status).toBe(404);
    mocks.resolve.mockResolvedValue(null);
    expect((await GET()).status).toBe(403);
    expect((await POST(post(mutation))).status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects cross-origin, oversized and invalid changes before updating", async () => {
    expect((await POST(post(mutation, "https://example.test"))).status).toBe(403);
    expect((await POST(post({ ...mutation, value: "x".repeat(2050) }))).status).toBe(413);
    expect((await POST(post({ ...mutation, accountId: "another-account" }))).status).toBe(400);
    expect((await POST(post({ ...mutation, value: { markupOnCostPercent: -1 } }))).status).toBe(400);
    expect((await POST(post({ ...mutation, topic: "labor", value: { hourlyCostEur: 38.17 } }))).status).toBe(400);
    expect((await POST(post({ ...mutation, value: { ratePercent: 21 } }))).status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("uses verified scope and returns a stale-write conflict without retrying", async () => {
    mocks.update.mockResolvedValue({ status: "conflict" });
    const response = await POST(post(mutation));
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(scope, mutation);
  });
});
