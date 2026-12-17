import { afterEach, expect, it, vi } from "vitest";
import { managedPublicPriceLookup, publicPriceTool } from "./managed-public-price-search";
import { publicPriceProducts } from "./managed-price-evidence";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./budget-service", () => ({ budgetRpcClient: () => ({ rpc }) }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rpc.mockReset(); });

it("does not forward application identifiers or private text to public search", async () => {
  vi.stubEnv("MANAGED_PUBLIC_PRICE_SEARCH", "1");
  vi.stubEnv("OPENAI_API_KEY", "synthetic-provider-key");
  const network = vi.fn().mockResolvedValue(Response.json({ status: "completed", output: [] }));
  vi.stubGlobal("fetch", network);
  rpc.mockResolvedValueOnce({ data: { status: "started", lease: crypto.randomUUID() } }).mockResolvedValueOnce({ data: true });
  const scope = { accountId: "synthetic-account-canary", userId: "synthetic-user-canary" };
  const action = { name: publicPriceTool.name, call_id: "synthetic-call-canary", turn_id: "synthetic-provider-turn-canary" };
  const product = "tile_adhesive_25kg";
  await expect(managedPublicPriceLookup(scope, "synthetic-chat-canary", "synthetic-local-turn-canary", {
    ...action, arguments: { product, instructions: "synthetic-private-text-canary" },
  })).resolves.toHaveProperty("error");
  expect(network).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
  await expect(managedPublicPriceLookup(scope, "synthetic-chat-canary", "synthetic-local-turn-canary", {
    ...action, arguments: { product },
  })).resolves.toEqual({ candidates: [] });
  expect(network).toHaveBeenCalledTimes(1);
  const [destination, outbound] = network.mock.calls[0];
  expect(destination).toBe("https://api.openai.com/v1/responses");
  expect(outbound.body).not.toContain("canary");
  expect(JSON.parse(outbound.body)).toMatchObject({ store: false, input: [expect.objectContaining({ role: "developer" }),
    { role: "user", content: publicPriceProducts[product] }] });
});
