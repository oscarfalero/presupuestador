import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findPublicMarketPrices, isMarketReference } from "./managed-market-prices";

vi.mock("server-only", () => ({}));
const fetcher = vi.fn();
const account = "pilot";
const url = "https://shop.example.test/p/white-15l";
const query = { products: [{ kind: "pintura interior", variant: "lavable" }] };
const row = { index: 0, sourceUrl: url, priceEUR: 24.2, netEUR: 20, unit: "cubo de 15 L", packLitres: 15,
  offerText: "Envase de 15 L — 24,20 €", basis: "gross", note: "IVA del 21 % incluido." };
const reply = (sourceUrl = url, candidate: typeof row | Record<string, unknown> = row) => Response.json({ status: "completed", output: [
  { type: "web_search_call", status: "completed", action: { type: "open_page", url: sourceUrl } },
  { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: [candidate] }) }] },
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
  const [{ sourceUrl, sourceLabel, marketReceipt, marketPackLitres }] = references;
  expect(fetcher).toHaveBeenCalledTimes(1);
  const body = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(body.input).toBe('["pintura interior lavable"]');
  expect(JSON.stringify(body)).not.toContain(scope);
  expect(body).toMatchObject({ store: false, tool_choice: "required" });
  const ref = { sourceUrl, sourceLabel, marketReceipt, marketPackLitres, price: 20 };
  expect(isMarketReference(scope, ref)).toBe(true);
  expect(isMarketReference("other:chat:turn", ref)).toBe(false);
  expect(isMarketReference(scope, { ...ref, price: 99 })).toBe(false);
  expect(isMarketReference(scope, { ...ref, marketPackLitres: 4 })).toBe(false);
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
  fetcher.mockResolvedValueOnce(reply(url, { ...row, netEUR: null, basis: "unknown" }));
  const { references: [ref] } = await findPublicMarketPrices(account, "scope", "uncertain", query);
  expect(ref.netEUR).toBeNull();
  expect(isMarketReference("scope", { ...ref, price: 0 })).toBe(true);
  expect(isMarketReference("scope", { ...ref, price: ref.priceEUR })).toBe(false);
});

it.each([
  { unit: "cubo de 4 L", packLitres: 4, offerText: "Envase de 4 L — 24,20 €" },
  { offerText: "Envase de 4 L — 24,20 €" },
  { offerText: "Envase de 15 L — 14,01 €" },
  { offerText: "Envase de 4 L — 24,20 €; envase de 15 L — 54,20 €" },
].map((change, index) => [index, change] as const))("rejects a conflicting published pack or amount (%s)", async (index, change) => {
  fetcher.mockResolvedValueOnce(reply(url, { ...row, ...change }));
  expect((await findPublicMarketPrices(account, "scope", `mismatch-${index}`, query)).references).toEqual([]);
});

it("does not accept an offer from a search result alone", async () => {
  fetcher.mockResolvedValueOnce(Response.json({ status: "completed", output: [
    { type: "web_search_call", action: { type: "search", sources: [{ url }] } },
    { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: [row] }) }] },
  ] }));
  expect((await findPublicMarketPrices(account, "scope", "search-only", query)).references).toEqual([]);
});

it("does not return an unobserved URL and fails closed outside the rollout", async () => {
  fetcher.mockResolvedValueOnce(reply("https://other.example.test/p/white"));
  expect((await findPublicMarketPrices(account, "scope", "missing", query)).references).toEqual([]);
  expect((await findPublicMarketPrices("outsider", "scope", "missing", query)).references).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
