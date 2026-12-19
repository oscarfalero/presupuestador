import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managedIsolatedResearchEnabled, researchPublicMaterialSpecs } from "./managed-isolated-research";

vi.mock("server-only", () => ({}));
const fetchMock = vi.fn();
const account = "synthetic-account";
const input = { products: ["Pavimento porcelánico C3", "Adhesivo C2TE 25 kg"], preferredDomains: ["shop.example.test"] };
const url = "https://shop.example.test/p/adhesivo";
const reference = { productIndex: 1, product: "Adhesivo C2TE 25 kg", url, priceEUR: 12.1, unit: "saco", vat: "included", netEUR: 10, note: "12,10 / 1,21" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
  vi.stubEnv("MANAGED_ISOLATED_WEB_QA_ACCOUNT", account);
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
  vi.stubEnv("OPENAI_API_KEY", "fake-unit-test-key");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function providerResponse(rows: unknown[]) {
  return Response.json({ status: "completed", output: [
    { type: "web_search_call", action: { sources: [{ url }] } },
    { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: rows }) }] },
  ] });
}

describe("isolated originals research", () => {
  it.each([["NODE_ENV", "production"], ["NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example.test"],
    ["MANAGED_NATIVE_WEB_SEARCH", "1"], ["MANAGED_CHAT_ORIGINALS", "0"], ["MANAGED_ISOLATED_WEB_QA_ACCOUNT", "other-account"]])(
    "fails closed with %s=%s", async (flag, value) => {
      vi.stubEnv(flag, value);
      expect(managedIsolatedResearchEnabled(account)).toBe(false);
      expect(await researchPublicMaterialSpecs(account, "gated", input)).toHaveProperty("error");
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it.each([{ ...input, document: "PRIVATE_FILE_CANARY" }, { ...input, products: ["cliente@example.test"] },
    { ...input, products: ["adhesivo\nPRIVATE_NOTE_CANARY"] }, { ...input, preferredDomains: ["shop.example.test/private"] }])(
    "rejects malformed or out-of-projection inputs before a paid call (%j)", async (value) => {
      expect(await researchPublicMaterialSpecs(account, "invalid", value)).toHaveProperty("error");
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it("sends just the validated projection to a fresh Terra request and returns one consulted reference per product", async () => {
    fetchMock.mockResolvedValueOnce(providerResponse([
      { ...reference, url: "https://shop.example.test/p/not-consulted" }, { ...reference, vat: "unknown" },
      reference, { ...reference, priceEUR: 13 }, { ...reference, productIndex: 4 },
    ]));
    const lookup = researchPublicMaterialSpecs(account, "dedup", input);
    expect(await Promise.all([lookup, researchPublicMaterialSpecs(account, "dedup", input)])).toEqual([{ references: [reference] }, { references: [reference] }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetchMock.mock.calls[0];
    expect(endpoint).toBe("https://api.openai.com/v1/responses");
    const payload = JSON.parse(options.body);
    expect(payload).toMatchObject({ model: "gpt-6.1-terra", reasoning: { effort: "low" }, store: false, tools: [{ type: "web_search" }] });
    expect(payload.input).toBe(JSON.stringify(input));
    expect(payload).not.toHaveProperty("previous_response_id");
    expect(payload).not.toHaveProperty("conversation");
    expect(await researchPublicMaterialSpecs(account, "dedup", { ...input, products: ["toallero 500 × 800"] })).toHaveProperty("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns pending-compatible failure without retrying an ambiguous provider failure", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect(await researchPublicMaterialSpecs(account, "timeout", input)).toHaveProperty("error");
    expect(await researchPublicMaterialSpecs(account, "timeout", input)).toHaveProperty("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
