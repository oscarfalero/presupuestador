import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeWebBudget } from "../../../lib/budget-service";
import { POST } from "./route";

vi.mock("../../../lib/budget-service", () => ({ writeWebBudget: vi.fn() }));
vi.mock("../../../lib/supabase-server", () => ({ createAuthedServerClient: vi.fn() }));
const write = vi.mocked(writeWebBudget);
const userId = "a0000000-0000-4000-8000-000000000068";
const accountId = "b0000000-0000-4000-8000-000000000068";
const origin = "http://localhost:3000";

function post(body: string, override: Record<string, string> = {}) {
  return POST(new Request(`${origin}/api/budget-sync`, { method: "POST", body, headers: {
    Origin: origin, "Content-Type": "application/json", "X-Budget-User": userId, "X-Budget-Account": accountId,
    ...override,
  } }));
}

beforeEach(() => write.mockReset());

describe("budget sync route", () => {
  it("rejects cross-origin requests and unscoped writes before calling the service", async () => {
    expect((await post("{}", { Origin: "http://example.test" })).status).toBe(403);
    expect((await post("{}", { "X-Budget-Account": "" })).status).toBe(403);
    expect(write).not.toHaveBeenCalled();
  });

  it("forwards the tab's expected identity and returns an explicit conflict", async () => {
    write.mockResolvedValue({ status: "conflict", currentVersion: 4 });
    const response = await post('{"action":"update"}');
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "conflict", currentVersion: 4 });
    expect(write).toHaveBeenCalledWith({ action: "update" }, { userId, accountId });
  });

  it("rejects malformed or oversized bodies without processing a mutation", async () => {
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify("x".repeat(2_500_001)))).status).toBe(400);
    expect(write).not.toHaveBeenCalled();
  });
});
