import { afterEach, expect, it, vi } from "vitest";
import { managedNativeWebEnabled } from "./managed-native-web";

vi.mock("server-only", () => ({}));
afterEach(() => vi.unstubAllEnvs());

it("runs only against the synthetic database in development", () => {
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example.test");
  expect(managedNativeWebEnabled("pilot")).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
  expect(managedNativeWebEnabled("pilot")).toBe(true);
});

it("opts in only the named production account and only with originals disabled", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNTS", undefined);
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNT", "pilot");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(managedNativeWebEnabled("pilot")).toBe(false);
  vi.stubEnv("VERCEL_ENV", "production");
  expect(managedNativeWebEnabled("other")).toBe(false);
  expect(managedNativeWebEnabled("pilot")).toBe(true);
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
  expect(managedNativeWebEnabled("pilot")).toBe(false);
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
  expect(managedNativeWebEnabled("pilot")).toBe(false);
});

it("uses explicit multi-account configuration and lets an empty list revoke the legacy default", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNT", "old-account");
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNTS", " first-account, second-account ");
  expect(managedNativeWebEnabled("first-account")).toBe(true);
  expect(managedNativeWebEnabled("second-account")).toBe(true);
  expect(managedNativeWebEnabled("old-account")).toBe(false);
  expect(managedNativeWebEnabled("second")).toBe(false);
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNTS", "");
  expect(managedNativeWebEnabled("old-account")).toBe(false);
});
