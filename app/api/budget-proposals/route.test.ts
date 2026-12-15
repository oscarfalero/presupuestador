import { beforeEach, describe, expect, it, vi } from "vitest";
import { listWebBudgetProposals, manageWebBudgetProposal, stageWebBudgetProposal } from "../../../lib/budget-proposals";
import { GET, POST } from "./route";

vi.mock("../../../lib/budget-proposals", () => ({ listWebBudgetProposals: vi.fn(), manageWebBudgetProposal: vi.fn(), stageWebBudgetProposal: vi.fn() }));
const list = vi.mocked(listWebBudgetProposals);
const stage = vi.mocked(stageWebBudgetProposal);
const manage = vi.mocked(manageWebBudgetProposal);
const userId = "a0000000-0000-4000-8000-000000000070";
const accountId = "b0000000-0000-4000-8000-000000000070";
const proposalId = "c0000000-0000-4000-8000-000000000070";
const origin = "http://localhost:3000";
const url = `${origin}/api/budget-proposals`;

function post(body: unknown, override: Record<string, string> = {}) {
  return POST(new Request(url, { method: "POST", body: JSON.stringify(body), headers: {
    Origin: origin, "Content-Type": "application/json", "X-Budget-User": userId, "X-Budget-Account": accountId,
    ...override,
  } }));
}

beforeEach(() => { stage.mockReset(); manage.mockReset(); list.mockReset(); });

describe("web budget proposal boundary", () => {
  it("rejects cross-origin and unscoped writes before invoking a service", async () => {
    expect((await post({ action: "confirm", proposalId }, { Origin: "http://other.example.test" })).status).toBe(403);
    expect((await post({ action: "confirm", proposalId }, { "X-Budget-Account": "" })).status).toBe(403);
    expect(manage).not.toHaveBeenCalled();
  });

  it("cannot sneak changed operations or a replacement document into confirmation", async () => {
    expect((await post({ action: "confirm", proposalId, document: { name: "unreviewed" } })).status).toBe(400);
    expect((await post({ action: "confirm", proposalId, operations: [] })).status).toBe(400);
    expect((await post({ action: "stage", proposal: { kind: "create", document: {} } })).status).toBe(400);
    expect(manage).not.toHaveBeenCalled();
    expect(stage).not.toHaveBeenCalled();
  });

  it("lists only within the tab's expected scope", async () => {
    list.mockResolvedValue({ status: "ok", proposals: [] });
    const headers = { "X-Budget-User": userId, "X-Budget-Account": accountId };
    expect((await GET(new Request(url, { headers }))).status).toBe(200);
    expect(list).toHaveBeenCalledWith({ userId, accountId });
    expect((await GET(new Request(url, { headers: { "X-Budget-User": userId } }))).status).toBe(403);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("reads privately and returns a stale confirmation as a conflict", async () => {
    manage.mockResolvedValueOnce({ status: "pending", proposalId }).mockResolvedValueOnce({ status: "conflict" });
    const response = await GET(new Request(`${url}?id=${proposalId}`));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "pending", proposalId });
    expect(manage).toHaveBeenNthCalledWith(1, proposalId, { action: "read" });
    expect((await post({ action: "confirm", proposalId })).status).toBe(409);
    expect(manage).toHaveBeenNthCalledWith(2, proposalId, { action: "confirm", scope: { userId, accountId } });
  });
});
