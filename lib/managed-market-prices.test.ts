import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findPublicMarketPrices, isMarketReference } from "./managed-market-prices";

vi.mock("server-only", () => ({}));
const fetcher = vi.fn();
const account = "pilot";
const url = "https://shop.example.test/p/white";
const query = { products: [{ kind: "pintura interior", variant: "lavable" }] };
const row = { index: 0, sourceUrl: url, priceEUR: 24.2, netEUR: 20, unit: "cubo", basis: "gross", note: "IVA del 21 % incluido." };
const reply = (sourceUrl = url) => Response.json({ status: "completed", output: [
  { type: "web_search_call", action: { sources: [{ url: sourceUrl }] } },
  { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: [row] }) }] },
] });
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", account);
  vi.stubEnv("MANAGED_ORIGINALS_PILOT_ACCOUNTS", account);
  vi.stubEnv("MANAGED_ORIGINALS_MARKET_PRICES", "1");
  vi.stubEnv("MANAGED_MARKET_REFERENCE_SECRET", "test-signing-key-never-used-outside-tests");
  vi.stubEnv("OPENAI_API_KEY", "test-api-key");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fetcher.mockReset(); });

it("sends only canonical public terms; proves price, URL and scope of observed references", async () => {
  const scope = "private-account:chat:turn";
  fetcher.mockResolvedValueOnce(reply());
  const { references } = await findPublicMarketPrices(account, scope, "call1", query);
  expect(references).toHaveLength(1);
  const [{ sourceUrl, sourceLabel, marketReceipt }] = references;
  expect(fetcher).toHaveBeenCalledTimes(1);
  const body = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(body.input).toBe('["pintura interior lavable"]');
  expect(JSON.stringify(body)).not.toContain(scope);
  expect(body).toMatchObject({ store: false, tool_choice: "required" });
  const ref = { sourceUrl, sourceLabel, marketReceipt: marketReceipt ?? undefined, price: 20 };
  expect(isMarketReference(scope, ref)).toBe(true);
  expect(isMarketReference("other:chat:turn", ref)).toBe(false);
  expect(isMarketReference(scope, { ...ref, price: 99 })).toBe(false);
  expect(isMarketReference(scope, { ...ref, sourceUrl: "https://elsewhere.example.test/" })).toBe(false);
  expect(await findPublicMarketPrices(account, scope, "call1", query)).toEqual({ references });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  { products: [{ kind: "pintura de obra privada" }] },
  { products: [{ kind: "pintura interior", variant: "privado" }] },
  { products: [{ kind: "pintura interior", address: "privado" }] },
  { ...query, details: "privado" },
])("never dispatches free text or excess fields (%j)", async (input) => {
  expect((await findPublicMarketPrices(account, "scope", "invalid", input)).references).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});

it("allows a gross or uncertain observation to be saved only as a pending reference", async () => {
  fetcher.mockResolvedValueOnce(Response.json({ status: "completed", output: [
    { type: "web_search_call", action: { sources: [{ url }] } },
    { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: [
      { ...row, netEUR: null, basis: "unknown" },
    ] }) }] },
  ] }));
  const { references: [ref] } = await findPublicMarketPrices(account, "scope", "uncertain", query);
  expect(ref.netEUR).toBeNull();
  expect(isMarketReference("scope", { ...ref, price: 0 })).toBe(true);
  expect(isMarketReference("scope", { ...ref, price: ref.priceEUR })).toBe(false);
});

it("does not return an unobserved URL and fails closed outside the rollout", async () => {
  fetcher.mockResolvedValueOnce(reply("https://other.example.test/p/white"));
  expect((await findPublicMarketPrices(account, "scope", "missing", query)).references).toEqual([]);
  expect((await findPublicMarketPrices("outsider", "scope", "missing", query)).references).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
