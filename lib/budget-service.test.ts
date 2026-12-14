import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { resolveAccountContext } from "./account-context";
import { writeWebBudget } from "./budget-service";

vi.mock("server-only", () => ({}));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn() }));
vi.mock("./account-context", () => ({ resolveAccountContext: vi.fn() }));
vi.mock("./supabase-server", () => ({ createAuthedServerClient: vi.fn() }));

const resolve = vi.mocked(resolveAccountContext);
const rpc = vi.fn();
const request = {
  action: "delete", budgetId: "budget", expectedVersion: 4, operationId: "67000000-0000-4000-8000-000000000001",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "publishable-test-key");
  vi.stubEnv("SUPABASE_BUDGET_SECRET_KEY", "secret-test-key");
  resolve.mockResolvedValue({ accountId: "account-from-session", userId: "user-from-session", role: "owner" });
  vi.mocked(createClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof createClient>);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("writeWebBudget", () => {
  it("denies requests without a verified membership before creating a privileged client", async () => {
    resolve.mockResolvedValue(null);
    expect(await writeWebBudget(request)).toEqual({ status: "forbidden" });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("rejects an injected account, actor or channel before calling Postgres", async () => {
    await expect(writeWebBudget({ ...request, accountId: "other", actorId: "other", channel: "telegram" })).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the verified actor/account and server-selected channel, and exposes version conflicts", async () => {
    rpc.mockResolvedValue({ data: { status: "conflict", currentVersion: 6 }, error: null });
    expect(await writeWebBudget(request)).toEqual({ status: "conflict", currentVersion: 6 });
    expect(rpc).toHaveBeenCalledWith("write_budget_version", {
      p_account_id: "account-from-session", p_actor_id: "user-from-session", p_channel: "web",
      p_action: "delete", p_budget_id: "budget", p_operation_id: request.operationId,
      p_expected_version: 4, p_document: null,
    });
  });
});
