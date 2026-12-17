import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { maintainManagedSessions } from "./managed-session-lifecycle";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./budget-service", () => ({ budgetRpcClient: () => ({ rpc }) }));
const fetchMock = vi.fn();
const token = "a0000000-0000-4000-8000-000000000088";
const local = { chats: 0, prices: 1, turns: 0, usage: 0, confirmations: 0, overdue: 0 };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
  rpc.mockImplementation(async (name: string) => ({ data: name === "prune_assistant_local_history" ? local :
    name === "claim_managed_session_cleanup" ? [{ sessionId: "sess_test", token, attempts: 3 }] : true }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("requests cancellation and keeps cleanup pending while a provider turn is active", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ data: [{ status: "running" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
  await expect(maintainManagedSessions()).resolves.toMatchObject({ verified: 0, deferred: 1, repeated: 1 });
  expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: "POST", body: '{"events":[{"type":"agent.session.input.cancel"}]}' });
  expect(rpc).toHaveBeenLastCalledWith("settle_managed_session_cleanup", { p_session_id: "sess_test", p_token: token, p_verified_missing: false });
  expect(fetchMock.mock.calls).not.toContainEqual(expect.arrayContaining([expect.objectContaining({ method: "DELETE" })]));
});

it("deletes published artifacts before the session and checks from a new request", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ data: [{ status: "completed" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "artifact_test" }] })).mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(maintainManagedSessions()).resolves.toMatchObject({ verified: 0, deferred: 1 });
  expect(fetchMock).toHaveBeenLastCalledWith("https://api.openai.com/v1/agents/sessions/sess_test/artifacts/artifact_test", expect.objectContaining({ method: "DELETE" }));
});

it.each([200, 403, 404])("records verification only when re-reading the deleted session returns 404 (%i)", async (status) => {
  fetchMock.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ data: [{ status: "cancelled" }] }))
    .mockResolvedValueOnce(Response.json({ data: [], has_more: false })).mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status }));
  await expect(maintainManagedSessions()).resolves.toMatchObject({ verified: status === 404 ? 1 : 0 });
  expect(rpc).toHaveBeenLastCalledWith("settle_managed_session_cleanup", { p_session_id: "sess_test", p_token: token, p_verified_missing: status === 404 });
});
