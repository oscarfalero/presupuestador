import { z } from "zod";
import { budgetIdSchema, budgetItemSchema, InvalidBudgetMutation } from "./budget-service-domain";
import { managedProposalOperations, prepareBudgetProposal } from "./budget-proposal-domain";
import { breakdownTotal, round2 } from "./calc";
import { publicPriceLabel, type PublicPriceEvidence } from "./managed-price-evidence";

export const managedEdit = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), operations: managedProposalOperations }),
  z.strictObject({ kind: z.literal("update"), operations: managedProposalOperations }),
  z.strictObject({ kind: z.literal("restore_item"), itemId: budgetIdSchema, version: z.number().int().positive().nullable() }),
  z.strictObject({ kind: z.literal("open_budget"), name: z.string().trim().min(2).max(200) }),
]);
export const managedReply = z.strictObject({ message: z.string().trim().min(1).max(2000), edit: managedEdit.nullable() });

const openBudget = z.object({ name: z.string(), ivaPct: z.number(), ivaIncluded: z.boolean(), ivaPending: z.boolean().optional(),
  chapters: z.array(z.object({ id: budgetIdSchema, title: z.string() })).max(150),
  items: z.array(z.object({ id: budgetIdSchema, chapterId: budgetIdSchema, title: z.string(), um: z.string(),
    quantity: z.number(), price: z.number(), breakdown: budgetItemSchema.shape.breakdown })).max(150),
});

export function managedBudgetContext(document: unknown) {
  const budget = openBudget.safeParse(document).data;
  if (!budget) return null;
  if (JSON.stringify(budget).length <= 24_000) return { ...budget, breakdownsIncluded: true };
  const compact = { ...budget, breakdownsIncluded: false,
    items: budget.items.map(({ breakdown, ...item }) => { void breakdown; return item; }) };
  return JSON.stringify(compact).length <= 24_000 ? compact : null;
}

export class ManagedBreakdownMismatch extends InvalidBudgetMutation {}
export class ManagedPriceMismatch extends InvalidBudgetMutation {}

type PricingContext = { searched: boolean; candidates: PublicPriceEvidence[] };
export function prepareManagedBudget(input: Parameters<typeof prepareBudgetProposal>[0], budgetId: string, saved?: unknown, pricing?: PricingContext) {
  const references = new Map(pricing?.candidates.map((row) => [row.id, row]));
  const operations = input.operations.map((op) => {
    if (op.op !== "set_item_breakdown") return op;
    const materials = op.breakdown.materials.map(({ webPriceId, ...row }) => {
      if (!webPriceId) {
        if (pricing?.searched && row.price > 0) throw new ManagedPriceMismatch("A material price from a research turn needs a public observation");
        return row;
      }
      const evidence = references.get(webPriceId);
      if (!evidence || evidence.vat !== "excluded" || row.quantity !== 1) {
        throw new ManagedPriceMismatch("Price evidence missing, cannot confirm net VAT, or incompatible pack quantity");
      }
      return { ...row, price: evidence.price, sourceUrl: evidence.url, sourceLabel: publicPriceLabel(evidence) };
    });
    return { ...op, breakdown: { ...op.breakdown, materials } };
  });
  const prepared = prepareBudgetProposal({ ...input, operations }, budgetId, saved);
  const changes = new Set<string>();
  const explained = new Set<string>();
  for (const op of input.operations) {
    if (op.op === "add_item" || (op.op === "update_item" && op.fields.price !== undefined)) changes.add(op.id);
    if (op.op === "set_item_breakdown") explained.add(op.id);
  }
  for (const item of prepared.document.items) {
    if ((!changes.has(item.id) && !explained.has(item.id)) || item.price === 0) continue;
    if (!explained.has(item.id) || !item.breakdown || breakdownTotal(item.breakdown) !== round2(item.price)) {
      throw new ManagedBreakdownMismatch("Managed price needs a matching unit breakdown");
    }
  }
  return prepared;
}

export const managedBreakdownContract = [
  "When the user adds labor or other costs to an existing supplied item, normally update that item's breakdown in its current chapter. Put labor in labor and extra costs in otherCost, preserve the material, its source, and unrelated work. Create separate items or chapters only if requested or they are genuinely separate work.",
  "For an unambiguous consolidation, use one update: keep the original item and chapter, merge the relevant breakdowns without double counting, delete only the now-redundant item with delete_item, and then use delete_empty_chapter if its chapter is empty and no longer needed. Use move_item to relocate an existing item without recreating it; it appends to the destination chapter. Use exact IDs from the current quote. Never use zero quantity as a substitute for removal. Do not remove unrelated lines or chapters. Do not research already documented costs just to regroup them. Ask only if the intended target, cost conversion or scope is ambiguous.",
  "For each new item or change to a confirmed unit price, include set_item_breakdown after adding or identifying the item. Explain every known cost; for pending items record what is missing. Existing breakdowns are private internal budget data.",
  "Each breakdown is for ONE unit of the item (e.g. 1 m²), never for the full item quantity. Use materials with unique IDs, description, quantity, unit price, and a sourceLabel. A documented flat unit price can be one component at quantity 1; don't invent a materials/labor split.",
  "Source labels carry the evidence (file name, page, sheet/cell, prior confirmed price or direct user quote). Use sourceUrl only for a known real HTTP(S) source, never fabricate a URL. Use notes for conversions, labor assumptions, dated estimates, overhead or missing evidence; keep internal evidence in the breakdown, not client-facing descriptions.",
  "A calculated breakdown (priceStatus:calculated) automatically sets the item's unit price to the rounded sum of materials, labor and other costs, even if the existing price is zero or different. Do not send applyToPrice; it is obsolete. Do not override that price separately. An explicit unit rate belongs in the breakdown as a sourced component. Only use priceStatus:pending when costs are incomplete: keep the item unpriced and record what's missing, never apply a partial sum to a confirmed price. Apply rounding or adjustments only when requested or supported by a known rule, and document them in the breakdown rather than overriding the item price.",
  "Do not change a manual breakdown when changing quantity or unrelated fields. If breakdownsIncluded is false, don't assume an omitted breakdown is empty. Do not copy previous vendor evidence to a different price unless it really supports that price.",
].join("\n");