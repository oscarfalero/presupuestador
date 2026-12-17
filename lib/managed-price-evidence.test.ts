import { describe, expect, it } from "vitest";
import { canonicalPublicPriceUrl, fixedShowerSupplierUrl, observedFixedShowerPrices, observedPublicPrices, pageShowsNetPrice, type PublicPriceEvidence } from "./managed-price-evidence";
import { managedReply, prepareManagedBudget } from "./managed-chat-breakdown";

const url = "https://tienda.bigmatcordoba.es/shop/product/fixture";
const row = { title: "Adhesivo C2TE de prueba", url, price: 7.43, currency: "EUR", vat: "excluded", packageLabel: "saco de 25 kg",
  quote: "7,43 € sin impuestos" };
const answer = (candidate: unknown, source = url) => ({ status: "completed", output: [
  { type: "web_search_call", action: { type: "search", sources: [{ url: source }] } },
  { type: "message", content: [{ type: "output_text", text: `\`\`\`json\n${JSON.stringify({ candidates: [candidate] })}\n\`\`\`\nPublic citation.` }] },
] });

function draftedQuote(reference?: PublicPriceEvidence) {
  const parsed = managedReply.parse({ message: "Cotización", edit: { kind: "create", operations: [
    { op: "add_chapter", id: "adhesive", title: "Adhesivo" },
    { op: "add_item", id: "bag", chapterId: "adhesive", title: "Adhesivo", description: "25 kg", um: "ud", quantity: 2, price: null },
    { op: "set_item_breakdown", id: "bag", priceStatus: "calculated", breakdown: { notes: "Suministro por saco.",
      materials: [{ id: "bag", description: "Un saco", quantity: 1, price: 900, sourceLabel: "Texto no autorizado", sourceUrl: "https://example.test/",
        ...(reference ? { webPriceId: reference.id } : {}) }], labor: { hours: 0, ratePerHour: 0 }, otherCost: 0 } },
  ] } });
  if (parsed.edit?.kind !== "create") throw new Error("Expected a quote");
  return parsed.edit;
}

describe("public price evidence", () => {
  it("accepts only a seen supplier URL with a matching quoted price", () => {
    expect(observedPublicPrices(answer(row), "tile_adhesive_25kg", new Date("2026-12-16"))).toMatchObject([{ ...row, observedOn: "2026-12-16" }]);
    expect(observedPublicPrices(answer({ ...row, price: 80 }), "tile_adhesive_25kg")).toEqual([]);
    expect(observedPublicPrices(answer(row, "https://bauhaus.es/p/producto"), "tile_adhesive_25kg")).toEqual([]);
    expect(canonicalPublicPriceUrl("https://other.bauhaus.es/product")).toBeNull();
  });

  it("does not confuse gross and net when the public page lists both", () => {
    const html = '<b>8,99 €</b><span>IVA incluido</span><p><span>7,43</span> &euro; <span>sin impuestos</span></p>';
    expect(pageShowsNetPrice(html, 7.43)).toBe(true);
    expect(pageShowsNetPrice(html, 8.99)).toBe(false);
    expect(pageShowsNetPrice("<script>7,43 € sin impuestos</script><del>7,43 € sin impuestos</del>", 7.43)).toBe(false);
    expect(observedPublicPrices(answer({ ...row, quote: "7,43 €" }), "tile_adhesive_25kg")[0].vat).toBe("unknown");
  });

  it("ties a public shower price to the width and before-tax column of its own variant", () => {
    const variant = (width: number, net: string, gross: string, sku: string) => `<tr><td data-th="SKU">${sku}</td>
      <td data-th="Acabado Perfil mampara">Blanco</td><td data-th="Acabado Cristal mampara">Transparente</td>
      <td data-th="Ancho mampara">${width}</td><td data-th="PVP sin iva">${net} €</td><td data-th="PVP con iva">${gross} €</td></tr>`;
    const html = `<table>${variant(80, "325,22", "393,52", "9005175")}${variant(90, "335,01", "405,36", "9005186")}</table>`;
    expect(observedFixedShowerPrices(html)).toMatchObject([{ price: 335.01, url: fixedShowerSupplierUrl, vat: "excluded", title: expect.stringContaining("9005186") }]);
    expect(observedFixedShowerPrices(html.replaceAll("PVP sin iva", "PVP"))).toEqual([]);
  });

  it("uses the server observation, not the model's amount or URL, in the internal breakdown", () => {
    const [reference] = observedPublicPrices(answer(row), "tile_adhesive_25kg", new Date("2026-12-16"));
    const saved = prepareManagedBudget(draftedQuote(reference), "test-budget", undefined, { searched: true, candidates: [reference] });
    expect(saved.document.items[0].price).toBe(7.43);
    expect(saved.review.totals.after.subtotal).toBe(14.86);
    expect(saved.document.items[0].breakdown?.materials[0]).toMatchObject({ price: 7.43, sourceUrl: url, sourceLabel: expect.stringContaining("2026-12-16") });
    expect(saved.document.items[0].breakdown?.materials[0]).not.toHaveProperty("webPriceId");
    expect(() => prepareManagedBudget(draftedQuote(), "test-budget", undefined, { searched: true, candidates: [] })).toThrow();
    expect(() => prepareManagedBudget(draftedQuote(reference), "test-budget", undefined, { searched: true, candidates: [{ ...reference, vat: "included" }] })).toThrow();
  });
});
