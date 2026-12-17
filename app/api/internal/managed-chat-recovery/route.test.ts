import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), recover: vi.fn() }));
vi.mock("@/lib/managed-chat", () => ({ managedChatEnabled: mocks.enabled }));
vi.mock("@/lib/managed-chat-recovery", () => ({ recoverManagedChats: mocks.recover }));
const secret = "fictional-worker-secret-for-unit-tests-only";
const url = "http://localhost:3005/api/internal/managed-chat-recovery";
const request = (authorization?: string) => new Request(url, { method: "POST", headers: authorization ? { authorization } : {} });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MANAGED_CHAT_RECOVERY_SECRET", secret);
  mocks.enabled.mockReturnValue(true);
});
afterEach(() => vi.unstubAllEnvs());

it("does not run without the feature flag and a dedicated worker secret", async () => {
  mocks.enabled.mockReturnValueOnce(false);
  expect((await POST(request(`Bearer ${secret}`))).status).toBe(404);
  vi.stubEnv("MANAGED_CHAT_RECOVERY_SECRET", "");
  expect((await POST(request(`Bearer ${secret}`))).status).toBe(404);
  expect(mocks.recover).not.toHaveBeenCalled();
});

it("rejects unauthenticated callers and returns only aggregate stats to the worker", async () => {
  expect((await POST(request())).status).toBe(403);
  expect((await POST(request("Bearer wrong"))).status).toBe(403);
  expect(mocks.recover).not.toHaveBeenCalled();
  mocks.recover.mockResolvedValue({ claimed: 2, deferred: 1 });
  const response = await POST(request(`Bearer ${secret}`));
  expect(await response.json()).toEqual({ claimed: 2, deferred: 1 });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.recover).toHaveBeenCalledTimes(1);
});
