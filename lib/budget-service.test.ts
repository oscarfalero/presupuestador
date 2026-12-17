import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { resolveAccountContext } from "./account-context";
import { budgetRpcClient, writeWebBudget } from "./budget-service";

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
  vi.stubEnv("SUPABASE_SECRET_KEY", undefined);
  resolve.mockResolvedValue({ accountId: "account-from-session", userId: "user-from-session", role: "owner" });
  vi.mocked(createClient).mockReturnValue({ rpc } as unknown as ReturnType<typeof createClient>);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("privileged budget RPC client", () => {
  it("keeps the dedicated budget key ahead of the Vercel integration key", () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "integration-test-key");
    budgetRpcClient();
    expect(createClient).toHaveBeenCalledWith("http://127.0.0.1:54321", "secret-test-key", expect.anything());
  });

  it.each([undefined, " "])("uses the integration key when the dedicated key is %s", async (dedicated) => {
    vi.stubEnv("SUPABASE_BUDGET_SECRET_KEY", dedicated);
    vi.stubEnv("SUPABASE_SECRET_KEY", " integration-test-key ");
    rpc.mockResolvedValue({ data: { status: "applied", version: 5, replayed: false }, error: null });
    await expect(writeWebBudget(request)).resolves.toMatchObject({ status: "applied", version: 5 });
    expect(createClient).toHaveBeenCalledWith("http://127.0.0.1:54321", "integration-test-key", expect.anything());
  });

  it("fails closed without a server key even when the public key exists", () => {
    vi.stubEnv("SUPABASE_BUDGET_SECRET_KEY", undefined);
    expect(() => budgetRpcClient()).toThrow("Versioned budget writes are not configured");
    expect(createClient).not.toHaveBeenCalled();
  });
});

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
