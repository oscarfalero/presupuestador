import { expect, it } from "vitest";
import { isSameOrigin } from "./web-request";

it("uses the actual Host when Next normalizes the WSL browser origin", () => {
  expect(isSameOrigin(new Request("http://localhost:3002/api/budget-sync", {
    headers: { Host: "127.0.0.1:3002", Origin: "http://127.0.0.1:3002" },
  }))).toBe(true);
});

it("rejects a foreign or missing origin and ignores forwarded host", () => {
  const url = "https://example.test/api/budget-sync";
  for (const origin of ["http://example.test", "https://example.test.evil.test", "https://evil.test", "null"]) {
    expect(isSameOrigin(new Request(url, { headers: { Origin: origin, "X-Forwarded-Host": "evil.test" } }))).toBe(false);
  }
  expect(isSameOrigin(new Request(url))).toBe(false);
});
