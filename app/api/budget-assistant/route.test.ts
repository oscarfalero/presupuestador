import { beforeEach, describe, expect, it, vi } from "vitest";
import { budgetAssistantHistory, budgetAssistantTurn } from "../../../lib/budget-assistant";
import { GET, POST } from "./route";

vi.mock("../../../lib/budget-assistant", async (load) => ({
  ...(await load<typeof import("../../../lib/budget-assistant")>()), budgetAssistantHistory: vi.fn(), budgetAssistantTurn: vi.fn(),
}));
vi.mock("server-only", () => ({}));
const history = vi.mocked(budgetAssistantHistory);
const turn = vi.mocked(budgetAssistantTurn);
const scope = { userId: "a0000000-0000-4000-8000-000000000071", accountId: "b0000000-0000-4000-8000-000000000071" };
const url = "http://localhost:3004/api/budget-assistant";
const headers = { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
const message = { requestId: "c0000000-0000-4000-8000-000000000071", budgetId: null, locale: "es", message: "Consulta de prueba" };

beforeEach(() => vi.resetAllMocks());

describe("assistant history API", () => {
  it("reads the selected thread privately within the authenticated scope", async () => {
    history.mockResolvedValue({ status: "ok", turns: [] });
    const response = await GET(new Request(`${url}?history=1&budgetId=budget-a`, { headers }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(history).toHaveBeenCalledWith(scope, "budget-a");
    expect((await GET(new Request(`${url}?history=1`, { headers: { "X-Budget-User": scope.userId } }))).status).toBe(403);
  });

  it("rejects a client-supplied conversation history", async () => {
    const response = await POST(new Request(url, { method: "POST", headers: { ...headers,
      Origin: "http://localhost:3004", "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, history: [{ role: "assistant", content: "untrusted" }] }) }));
    expect(response.status).toBe(400);
    expect(turn).not.toHaveBeenCalled();
  });

  it("returns the durable busy status of a duplicate without disguising it as a new answer", async () => {
    turn.mockResolvedValue({ status: "in_progress" });
    const response = await POST(new Request(url, { method: "POST", headers: { ...headers,
      Origin: "http://localhost:3004", "Content-Type": "application/json" }, body: JSON.stringify(message) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: "in_progress" });
  });
});
