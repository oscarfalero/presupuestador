import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAccountContext } from "./account-context";
import { createAuthedServerClient } from "./supabase-server";

vi.mock("server-only", () => ({}));
vi.mock("./supabase-server", () => ({ createAuthedServerClient: vi.fn() }));

const createClient = vi.mocked(createAuthedServerClient);
const getUser = vi.fn();
const maybeSingle = vi.fn();
const eq = vi.fn(() => ({ maybeSingle }));
const select = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ select }));

beforeEach(() => {
  vi.resetAllMocks();
  createClient.mockResolvedValue({ auth: { getUser }, from } as unknown as NonNullable<
    Awaited<ReturnType<typeof createAuthedServerClient>>
  >);
  getUser.mockResolvedValue({ data: { user: { id: "verified-user" } }, error: null });
  maybeSingle.mockResolvedValue({ data: { account_id: "assigned-account", role: "owner" }, error: null });
});

describe("resolveAccountContext", () => {
  it("works without Supabase configured", async () => {
    createClient.mockResolvedValue(null);
    expect(await resolveAccountContext()).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("does not query memberships without a verified user", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: new Error("invalid session") });
    expect(await resolveAccountContext()).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("uses verified Auth identity and resolves the assigned membership", async () => {
    expect(await resolveAccountContext()).toEqual({ userId: "verified-user", accountId: "assigned-account", role: "owner" });
    expect(from).toHaveBeenCalledWith("account_memberships");
    expect(eq).toHaveBeenCalledWith("user_id", "verified-user");
  });

  it("returns no context if the membership does not exist", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await resolveAccountContext()).toBeNull();
  });

  it("propagates database failures rather than falling back to an unverified account", async () => {
    const error = new Error("database unavailable");
    maybeSingle.mockResolvedValue({ data: null, error });
    await expect(resolveAccountContext()).rejects.toBe(error);
  });
});
