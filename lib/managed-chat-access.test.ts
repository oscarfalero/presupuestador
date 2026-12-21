import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managedChatAccess } from "./managed-chat";

const mocks = vi.hoisted(() => ({ context: vi.fn(), client: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./account-context", () => ({ resolveAccountContext: mocks.context }));
vi.mock("./supabase-server", () => ({ createAuthedServerClient: mocks.client }));

const scope = { accountId: "account-a", userId: "user-a" };
const query = { from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("BUDGET_ASSISTANT_MANAGED", "1");
  vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", `other, ${scope.accountId} , last`);
  vi.stubEnv("BUDGET_ASSISTANT_MODEL", "test-model");
  vi.stubEnv("OPENAI_API_KEY", "fake-unit-test-key");
  mocks.context.mockResolvedValue({ ...scope, role: "owner" });
  mocks.client.mockResolvedValue(query);
  query.from.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockResolvedValue({ data: { versioned_budgets_enabled: true } });
});
afterEach(() => vi.unstubAllEnvs());

describe("managed chat access", () => {
  it("admits an invited owner with a matching scope, provider configuration, and versioned budgets", async () => {
    await expect(managedChatAccess(scope)).resolves.toBe(true);
    expect(query.from).toHaveBeenCalledWith("accounts");
    expect(query.select).toHaveBeenCalledWith("versioned_budgets_enabled");
    expect(query.eq).toHaveBeenCalledWith("id", scope.accountId);
  });

  it("does not resolve a session when managed chat is disabled", async () => {
    vi.stubEnv("BUDGET_ASSISTANT_MANAGED", "0");
    await expect(managedChatAccess(scope)).resolves.toBe(false);
    expect(mocks.context).not.toHaveBeenCalled();
  });

  it.each([null, { ...scope, accountId: "other" }, { ...scope, userId: "other" }])("rejects an absent or mismatched session (%j)", async (account) => {
    mocks.context.mockResolvedValue(account);
    await expect(managedChatAccess(scope)).resolves.toBe(false);
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("does not grant managed chat access through the former local preview", async () => {
    vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", "other");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BUDGET_ASSISTANT_PREVIEW", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "local-unit-test-key");
    await expect(managedChatAccess(scope)).resolves.toBe(false);
  });

  it.each(["OPENAI_API_KEY", "BUDGET_ASSISTANT_MODEL"])("rejects an empty %s", async (name) => {
    vi.stubEnv(name, " ");
    await expect(managedChatAccess(scope)).resolves.toBe(false);
  });

  it("rejects accounts without versioned budgets", async () => {
    query.maybeSingle.mockResolvedValue({ data: { versioned_budgets_enabled: false } });
    await expect(managedChatAccess(scope)).resolves.toBe(false);
  });
});
