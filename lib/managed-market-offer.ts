// Deterministic checks on the offer details extracted from an opened public page.
// A consulted URL alone is not evidence that the amount and presentation match.
function litreAmounts(text: string) {
  return [...text.normalize("NFKC").matchAll(/(?:^|[^\p{L}\p{N}.])(\d+(?:[.,]\d+)?)\s*(?:-\s*)?(?:litros?|l)(?![\p{L}\p{N}])/giu)]
    .map((match) => Number(match[1].replace(",", ".")));
}

function euroAmounts(text: string) {
  const number = "(?:\\d{1,3}(?:[.\\u00a0 ]\\d{3})+|\\d+)(?:,\\d{1,2}|\\.\\d{1,2})?";
  return [...text.matchAll(new RegExp(`(?:^|[^\\d.,])(${number})\\s*(?:€|EUR\\b)|(?:€|EUR\\s)\\s*(${number})`, "giu"))]
    .map((match) => {
      const value = (match[1] ?? match[2]).replace(/[\s\u00a0]/g, "");
      return Number(value.includes(",") ? value.replaceAll(".", "").replace(",", ".") : value.replace(/\.(?=\d{3}(?:\.|$))/g, ""));
    });
}

export function observedOfferMatches({ sourceUrl, priceEUR, unit, packLitres, offerText }: {
  sourceUrl: string; priceEUR: number; unit: string; packLitres: number | null; offerText: string;
}) {
  const prices = [...new Set(euroAmounts(offerText))];
  if (prices.length !== 1 || prices[0] !== priceEUR) return false;
  let path: string;
  try { path = decodeURIComponent(new URL(sourceUrl).pathname); } catch { return false; }
  const pathLitres = litreAmounts(path);
  const stated = litreAmounts(unit);
  const observed = [...new Set(litreAmounts(offerText))];
  if (packLitres === null) return !pathLitres.length && !stated.length && !observed.length;
  return stated.length === 1 && stated[0] === packLitres && observed.length === 1 && observed[0] === packLitres &&
    pathLitres.every((amount) => amount === packLitres);
}
