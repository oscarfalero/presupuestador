import { z } from "zod";

export const publicPriceProducts = {
  shower_fixed_90: "Panel fijo de ducha de 90 cm, precio de una unidad",
  white_paint_10l: "Pintura blanca de interior, precio del envase de 10 litros",
  tile_adhesive_25kg: "Cemento cola C2TE para porcelánico, precio de un saco de 25 kg. Busca primero páginas de producto de BigMat Córdoba y Tevisa con precio sin IVA o sin impuestos.",
} as const;
export const publicPriceKey = z.enum(["shower_fixed_90", "white_paint_10l", "tile_adhesive_25kg"]);
export const publicPriceDomains = ["tienda.bigmatcordoba.es", "tevisa.es", "bigmatlillo.com", "leroymerlin.es", "bauhaus.es"];
export const fixedShowerSupplierUrl = "https://www.mengual.com/mampara-de-bano-fija-transparente";
const publicPriceHosts = new Set(publicPriceDomains.flatMap((domain) => domain === "tienda.bigmatcordoba.es" ? [domain] : [domain, `www.${domain}`]));
const products = z.strictObject({ title: z.string().trim().min(1).max(200), url: z.string().max(2000), price: z.number().positive().max(1_000_000),
  currency: z.literal("EUR"), vat: z.enum(["excluded", "included", "unknown"]), packageLabel: z.string().trim().min(1).max(80),
  quote: z.string().trim().min(1).max(240) });
const payload = z.strictObject({ candidates: z.array(products).max(3) });
export const publicPriceEvidence = products.extend({ id: z.uuid(), product: publicPriceKey, observedOn: z.iso.date() });
export type PublicPriceEvidence = z.infer<typeof publicPriceEvidence>;

export function canonicalPublicPriceUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.pathname === "/" ||
    !publicPriceHosts.has(url.hostname)) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^(gclid|fbclid)$/i.test(key)) url.searchParams.delete(key);
  return url.href;
}

const outputSchema = z.object({ status: z.literal("completed"), output: z.array(z.object({
  type: z.string(), action: z.object({ type: z.string(), sources: z.array(z.object({ url: z.string() })).nullish(), url: z.string().nullish() }).nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional(), annotations: z.array(z.object({ type: z.string(), url: z.string().optional() })).optional() })).optional(),
})) });

function quoteSupportsAmount(quote: string, price: number) {
  const amount = "(\\d+(?:[.\\u00a0 ]\\d{3})*(?:[.,]\\d{1,2})?)";
  const pattern = new RegExp(`(?:€|\\bEUR\\b)\\s*${amount}|${amount}\\s*(?:€|\\bEUR\\b)`, "gi");
  return [...quote.matchAll(pattern)].some((match) => {
    const number = (match[1] ?? match[2]).replace(/[\u00a0 ]/g, "");
    const normalized = number.includes(",") ? number.replaceAll(".", "").replace(",", ".") : number.replace(/\.(?=\d{3}(?:\.|$))/g, "");
    return Number(normalized) === price;
  });
}

const noTax = "(?:sin\\s+(?:iva|impuestos)|iva\\s+(?:excluido|no incluido)|\\+\\s*iva)";
function observedVat(quote: string): PublicPriceEvidence["vat"] {
  if (new RegExp(noTax, "i").test(quote)) return "excluded";
  if (/\biva\s+incluido\b|\bcon\s+iva\b/i.test(quote)) return "included";
  return "unknown";
}

function matchesProduct(product: z.infer<typeof publicPriceKey>, item: z.infer<typeof products>) {
  const detail = `${item.title} ${item.packageLabel}`;
  if (product === "tile_adhesive_25kg") return /\bC2\s*TE\b/i.test(item.title) && /\b25\s*kg\b/i.test(detail);
  if (product === "white_paint_10l") return /\bblanc[ao]\b/i.test(item.title) && /\b10\s*(?:l|litros?)\b/i.test(detail);
  return /\bfij[oa]\b/i.test(item.title) && /\b90\s*(?:cm\b|[×x])/i.test(detail);
}

export function observedPublicPrices(raw: unknown, product: z.infer<typeof publicPriceKey>, now = new Date()): PublicPriceEvidence[] {
  const response = outputSchema.safeParse(raw).data;
  if (!response) return [];
  const searched = new Set(response.output.filter((item) => item.type === "web_search_call" && item.action)
    .flatMap((item) => [...(item.action?.sources ?? []).map((source) => source.url), item.action?.url]).map(canonicalPublicPriceUrl));
  searched.delete(null);
  if (!searched.size) return [];
  const parts = response.output.filter((item) => item.type === "message").flatMap((item) => item.content ?? []);
  const text = parts.find((part) => part.type === "output_text")?.text ?? "";
  const block = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1] ?? text;
  let parsed: unknown;
  try { parsed = JSON.parse(block); } catch { return []; }
  const result = payload.safeParse(parsed).data;
  if (!result) return [];
  const seen = new Set<string>();
  return result.candidates.flatMap((item) => {
    const url = canonicalPublicPriceUrl(item.url);
    if (!url || seen.has(url) || !searched.has(url) || !matchesProduct(product, item) || !quoteSupportsAmount(item.quote, item.price)) return [];
    seen.add(url);
    const quotedVat = observedVat(item.quote);
    const vat = item.vat === quotedVat || item.vat === "unknown" ? quotedVat : "unknown";
    return [{ ...item, vat, url, product, id: crypto.randomUUID(), observedOn: now.toISOString().slice(0, 10) }];
  });
}

export function pageShowsNetPrice(html: string, price: number) {
  const text = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|del)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160|#xA0);/gi, " ").replace(/&(?:euro|#8364|#x20ac);/gi, "€")
    .replace(/\s+/g, " ");
  const amount = "\\d+(?:[. ]\\d{3})*(?:[.,]\\d{1,2})?";
  const money = `(?:${amount}\\s*(?:€|EUR\\b)|(?:€|\\bEUR)\\s*${amount})`;
  const adjacent = new RegExp(`(${money})\\s*[(:-]?\\s*${noTax}\\b|${noTax}\\b\\s*[:(-]?\\s*(${money})`, "gi");
  return [...text.matchAll(adjacent)].some((match) => quoteSupportsAmount(match[1] ?? match[2], price));
}

// This product page has one row per variant. Do not mix the width and tax columns of different rows.
export function observedFixedShowerPrices(html: string, now = new Date()): PublicPriceEvidence[] {
  const clean = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|del)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const text = (value: string) => value.replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160|#xA0);/gi, " ").replace(/&(?:euro|#8364|#x20ac);/gi, "€").replace(/\s+/g, " ").trim();
  const candidates: PublicPriceEvidence[] = [];
  for (const [, body] of clean.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cells = new Map([...body.matchAll(/<td\b[^>]*\bdata-th="([^"]+)"[^>]*>([\s\S]*?)<\/td\s*>/gi)].map(([, heading, content]) => [heading, text(content)]));
    const sku = cells.get("SKU") ?? "";
    const finish = cells.get("Acabado Perfil mampara") ?? "";
    const net = /^(\d+),(\d{2})\s*€$/.exec(cells.get("PVP sin iva") ?? "");
    if (!/^\d{5,12}$/.test(sku) || !/^[\p{L} -]{1,45}$/u.test(finish) || !net || cells.get("Ancho mampara") !== "90" || cells.get("Acabado Cristal mampara") !== "Transparente") continue;
    const price = Number(`${net[1]}.${net[2]}`);
    if (price > 0 && price <= 1_000_000) candidates.push({ id: crypto.randomUUID(), product: "shower_fixed_90", url: fixedShowerSupplierUrl,
      title: `Mengual · Mampara fija transparente 90 cm · ${finish} · ${sku}`, price, currency: "EUR", vat: "excluded", packageLabel: "unidad",
      quote: `${net[1]},${net[2]} € · PVP sin IVA · Ref. ${sku}`, observedOn: now.toISOString().slice(0, 10) });
  }
  return candidates.sort((a, b) => a.price - b.price).slice(0, 3);
}

export function publicPriceLabel(row: PublicPriceEvidence) {
  const tax = { excluded: "precio sin IVA", included: "IVA incluido", unknown: "IVA sin confirmar" } as const;
  return `Referencia web ES · ${row.observedOn} · ${row.title} · ${row.price} EUR/${row.packageLabel} · ${tax[row.vat]}`;
}