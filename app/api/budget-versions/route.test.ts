import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const { resolveAccountContext, rpc } = vi.hoisted(() => ({ resolveAccountContext: vi.fn(), rpc: vi.fn() }));
vi.mock("../../../lib/account-context", () => ({ resolveAccountContext }));
vi.mock("../../../lib/budget-service", () => ({ budgetRpcClient: () => ({ rpc }) }));

const userId = "a0000000-0000-4000-8000-000000000001";
const accountId = "a0000000-0000-4000-8000-000000000002";
const operationId = "a0000000-0000-4000-8000-000000000003";
const url = "https://example.test/api/budget-versions";
const scope = { "X-Budget-User": userId, "X-Budget-Account": accountId };
const body = { id: "legacy-1", sourceVersion: 1, expectedVersion: 4, operationId };
const get = (query = "?id=legacy-1", headers = scope) => GET(new Request(url + query, { headers }));
const post = (input: unknown = body, origin = "https://example.test", headers = scope) => POST(new Request(url, {
  method: "POST", headers: { ...headers, origin, "content-type": "application/json" }, body: JSON.stringify(input),
}));

beforeEach(() => {
  vi.resetAllMocks();
  resolveAccountContext.mockResolvedValue({ userId, accountId, role: "owner" });
});

describe("budget versions", () => {
  it("requires both scope headers and matches them against verified context", async () => {
    expect((await get(undefined, { ...scope, "X-Budget-User": "" })).status).toBe(403);
    expect((await post(body, undefined, { ...scope, "X-Budget-Account": "" })).status).toBe(403);
    expect(resolveAccountContext).not.toHaveBeenCalled();
    expect((await get(undefined, { ...scope, "X-Budget-Account": operationId })).status).toBe(403);
    resolveAccountContext.mockResolvedValue(null);
    expect((await post()).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lists only history metadata and passes the exclusive cursor and verified scope", async () => {
    const entry = { version: 3, createdAt: "2026-04-15T00:00:00Z", channel: "assistant" };
    rpc.mockResolvedValue({ data: { versions: [{ ...entry, document: { private: true } }], currentVersion: 4, nextBefore: 3 } });
    const response = await get("?id=legacy-1&before=4");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ versions: [entry], currentVersion: 4, nextBefore: 3 });
    expect(rpc).toHaveBeenCalledWith("read_budget_versions", {
      p_account_id: accountId, p_actor_id: userId, p_budget_id: "legacy-1", p_before: 4,
    });
  });

  it.each(["", "?id=", "?id=a&id=b", "?id=a&before=", "?id=a&before=0", "?id=a&before=1e2",
    "?id=a&before=9007199254740992", "?id=a&before=2&before=3"])("rejects invalid queries (%s)", async (query) => {
    expect((await get(query)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("blocks cross-origin POST before looking up auth", async () => {
    expect((await post(body, "https://other.test")).status).toBe(403);
    expect(resolveAccountContext).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([{ expectedVersion: "4" }, { sourceVersion: 0 }, { expectedVersion: 1.1 }, { operationId: "bad" },
    { document: {} }, { id: "x".repeat(9000) }])("rejects invalid restore fields (%j)", async (patch) => {
    expect((await post({ ...body, ...patch })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends only restore identity and version fields, and strips receipt internals", async () => {
    rpc.mockResolvedValue({ data: { status: "applied", version: 5, replayed: true } });
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "applied", version: 5 });
    expect(rpc).toHaveBeenCalledWith("restore_budget_version", {
      p_account_id: accountId, p_actor_id: userId, p_budget_id: body.id, p_source_version: 1,
      p_expected_version: 4, p_operation_id: operationId,
    });
  });

  it.each([["conflict", 409, "conflict"], ["idempotency_conflict", 409, "conflict"],
    ["not_found", 404, "not_found"], ["invalid", 400, "invalid"], ["forbidden", 403, "forbidden"]])(
    "maps %s without exposing RPC details", async (rpcStatus, code, status) => {
      rpc.mockResolvedValue({ data: { status: rpcStatus, currentVersion: 5 } });
      const response = await post();
      expect(response.status).toBe(code);
      expect(await response.json()).toEqual({ status });
    },
  );

  it("hides database errors", async () => {
    rpc.mockResolvedValue({ error: new Error("private database details") });
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  });
});
