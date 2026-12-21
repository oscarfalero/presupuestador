import { describe, expect, it, vi } from "vitest";
import { readQuoteContextForAgent } from "./assistant-quote-context";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./budget-service", () => ({ budgetRpcClient: () => ({ rpc }) }));

const scope = { accountId: "account", userId: "actor" };

describe("managed reads of saved quote defaults", () => {
  it.each([
    ["vat", { ratePercent: 21 }, "company_default"],
    ["margin", { markupOnCostPercent: 15 }, "company_default"],
    ["presentation", { detail: "concise" }, "personal_preference"],
  ] as const)("keeps scoped, read-only access to %s", async (topic, value, source) => {
    const entry = { topic, value, version: 2, validThrough: null };
    rpc.mockResolvedValueOnce({ data: { status: "ok", entries: [entry] } });
    await expect(readQuoteContextForAgent(scope, { topic })).resolves.toEqual({ entry: { ...entry, source } });
    expect(rpc).toHaveBeenLastCalledWith("read_assistant_quote_context", {
      p_account_id: scope.accountId, p_actor_id: scope.userId, p_topic: topic, p_for_agent: true,
    });
  });
});
