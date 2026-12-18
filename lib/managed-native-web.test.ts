import { afterEach, expect, it, vi } from "vitest";
import { managedNativeWebEnabled } from "./managed-native-web";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllEnvs());

it("keeps native research off outside the isolated developer environment", () => {
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example.test");
  expect(managedNativeWebEnabled()).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
  expect(managedNativeWebEnabled()).toBe(true);
  vi.stubEnv("NODE_ENV", "production");
  expect(managedNativeWebEnabled()).toBe(false);
});
