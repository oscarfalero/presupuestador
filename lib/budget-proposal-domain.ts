import { z } from "zod";
import { budgetIdSchema, InvalidBudgetMutation, prepareBudgetMutation } from "./budget-service-domain";
import { createBudget, type Budget, UNITS } from "./budget-types";
import { breakdownTotal, budgetSubtotal, budgetTotalWithIva, round2 } from "./calc";

const text = z.string().max(2_000);
const title = text.trim().min(1);
const amount = z.number().min(0).max(Number.MAX_SAFE_INTEGER);
const details = z.strictObject({
  number: text.optional(), name: title.optional(), clientName: text.optional(), address: text.optional(),
  date: z.union([z.iso.date(), z.literal("")]).optional(), intro: text.optional(), terms: text.optional(), payment: text.optional(),
  ivaIncluded: z.boolean().optional(), ivaPct: amount.max(100).nullable().optional(),
});
const itemFields = {
  title, description: text, um: z.enum(UNITS), quantity: amount.nullable(), price: amount.nullable(),
};
const setDetails = z.strictObject({ op: z.literal("set_details"), fields: details });
const addChapter = z.strictObject({ op: z.literal("add_chapter"), id: budgetIdSchema, title });
const addItem = z.strictObject({ op: z.literal("add_item"), id: budgetIdSchema, chapterId: budgetIdSchema, ...itemFields });
const operation = z.discriminatedUnion("op", [
  setDetails, addChapter, addItem,
  z.strictObject({ op: z.literal("rename_chapter"), id: budgetIdSchema, title }),
  z.strictObject({ op: z.literal("update_item"), id: budgetIdSchema, fields: z.strictObject(itemFields).partial() }),
]);
export const proposalOperations = z.array(operation).min(1).max(100);
export const proposalRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), operations: proposalOperations }),
  z.strictObject({ kind: z.literal("update"), budgetId: budgetIdSchema, baseVersion: z.number().int().positive(), operations: proposalOperations }),
]);
export type ProposalRequest = z.infer<typeof proposalRequest>;

const sourceUrl = z.url({ protocol: /^https?$/ }).max(2_000).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
});
const materialEvidence = z.strictObject({ id: budgetIdSchema, description: title, quantity: amount, price: amount,
  sourceLabel: title, sourceUrl: sourceUrl.optional() });
const setItemBreakdown = z.strictObject({
  op: z.literal("set_item_breakdown"), id: budgetIdSchema,
  priceStatus: z.enum(["calculated", "pending"]).optional(),
  // Older managed sessions may still emit this field. It no longer controls the price.
  applyToPrice: z.boolean().optional(),
  breakdown: z.strictObject({
    materials: z.array(materialEvidence).max(40),
    labor: z.strictObject({ hours: amount, ratePerHour: amount }), otherCost: amount, notes: title,
  }),
});
// Original documents are evidence for a new draft, never for a write to an existing budget.
const draftBreakdown = setItemBreakdown.omit({ applyToPrice: true }).extend({
  breakdown: setItemBreakdown.shape.breakdown.extend({
    materials: z.array(materialEvidence.omit({ sourceUrl: true })).max(40),
  }),
});
export const originalsDraftOperations = z.array(z.discriminatedUnion("op", [setDetails, addChapter, addItem, draftBreakdown])).min(1).max(100);

// Managed-only edits; historical proposal inputs are unchanged.
export const managedProposalOperations = z.array(z.union([operation, setItemBreakdown,
  z.strictObject({ op: z.literal("move_item"), id: budgetIdSchema, toChapterId: budgetIdSchema }),
  z.strictObject({ op: z.literal("delete_item"), id: budgetIdSchema }),
  z.strictObject({ op: z.literal("delete_empty_chapter"), id: budgetIdSchema }),
])).min(1).max(100);
type ManagedProposalRequest = Omit<Extract<ProposalRequest, { kind: "create" }>, "operations"> & { operations: z.infer<typeof managedProposalOperations> } |
  Omit<Extract<ProposalRequest, { kind: "update" }>, "operations"> & { operations: z.infer<typeof managedProposalOperations> };

function normalize(document: unknown, budgetId: string) {
  const mutation = prepareBudgetMutation({ action: "create", document, budgetId, operationId: crypto.randomUUID() });
  if (mutation.action !== "create") throw new InvalidBudgetMutation("Invalid proposal document");
  return mutation.document;
}

function totals(document: Budget) {
  const subtotal = budgetSubtotal(document.items);
  return { subtotal, total: budgetTotalWithIva(subtotal, document.ivaPct, document.ivaIncluded) };
}

/** Prepare an immutable proposal from trusted saved data; never take a full replacement document from callers. */
export function prepareBudgetProposal(input: ManagedProposalRequest, budgetId: string, saved?: unknown) {
  const before = input.kind === "update" ? normalize(saved, budgetId) : null;
  const document = before ? { ...before } : createBudget({ id: budgetId, ivaPct: 0 });
  const chapters = new Map(document.chapters.map((row) => [row.id, row]));
  const items = new Map(document.items.map((row) => [row.id, row]));
  const nextItemOrders = new Map<string, number>();
  for (const item of items.values()) nextItemOrders.set(item.chapterId, Math.max(item.order + 1, nextItemOrders.get(item.chapterId) ?? 0));
  const appendItemOrder = (chapterId: string) => {
    const next = nextItemOrders.get(chapterId) ?? 0;
    nextItemOrders.set(chapterId, next + 1);
    return next;
  };
  let nextChapterOrder = chapters.size;
  const deletedItems = new Set<string>();
  const deletedChapters = new Set<string>();
  let vatPending = !before || before.ivaPending === true;
  const pendingQuantities = new Set<string>();
  const pendingPrices = new Set<string>();
  const breakdownPrices = new Map<string, number | null>();

  for (const operation of input.operations) {
    switch (operation.op) {
      case "set_details": {
        const { ivaPct, ...fields } = operation.fields;
        Object.assign(document, fields);
        if (ivaPct !== undefined) {
          vatPending = ivaPct === null;
          document.ivaPct = ivaPct ?? 0;
        }
        break;
      }
      case "add_chapter":
        if (chapters.has(operation.id) || deletedChapters.has(operation.id)) throw new InvalidBudgetMutation("Chapter ID already used");
        chapters.set(operation.id, { id: operation.id, title: operation.title, order: nextChapterOrder++ });
        break;
      case "rename_chapter": {
        const chapter = chapters.get(operation.id);
        if (!chapter) throw new InvalidBudgetMutation("Unknown chapter ID");
        chapters.set(operation.id, { ...chapter, title: operation.title });
        break;
      }
      case "add_item": {
        const { id, chapterId, title, description, um, quantity, price } = operation;
        if (!chapters.has(chapterId) || items.has(id) || deletedItems.has(id)) throw new InvalidBudgetMutation("Unknown chapter or duplicate item ID");
        const order = appendItemOrder(chapterId);
        items.set(id, { id, chapterId, order, code: "", title, description, um, quantity: quantity ?? 0, price: price ?? 0 });
        if (quantity === null) pendingQuantities.add(id);
        if (price === null) pendingPrices.add(id);
        break;
      }
      case "set_item_breakdown": {
        const item = items.get(operation.id);
        if (!item) throw new InvalidBudgetMutation("Unknown item ID");
        items.set(item.id, { ...item, breakdown: operation.breakdown });
        breakdownPrices.set(item.id, operation.priceStatus === "pending" ? null : breakdownTotal(operation.breakdown));
        break;
      }
      case "update_item": {
        const item = items.get(operation.id);
        if (!item) throw new InvalidBudgetMutation("Unknown item ID");
        const { quantity, price, ...fields } = operation.fields;
        if (quantity !== undefined) {
          if (quantity === null) pendingQuantities.add(item.id); else pendingQuantities.delete(item.id);
        }
        if (price !== undefined) {
          if (price === null) pendingPrices.add(item.id); else pendingPrices.delete(item.id);
        }
        items.set(item.id, { ...item, ...fields, quantity: quantity === undefined ? item.quantity : quantity ?? 0,
          price: price === undefined ? item.price : price ?? 0 });
        break;
      }
      case "move_item": {
        const item = items.get(operation.id);
        if (!before || !item || !chapters.has(operation.toChapterId)) throw new InvalidBudgetMutation("Invalid item move");
        if (item.chapterId !== operation.toChapterId) items.set(item.id, {
          ...item, chapterId: operation.toChapterId, order: appendItemOrder(operation.toChapterId),
        });
        break;
      }
      case "delete_item": {
        if (!before || !items.delete(operation.id)) throw new InvalidBudgetMutation("Unknown item to remove");
        deletedItems.add(operation.id);
        breakdownPrices.delete(operation.id);
        break;
      }
      case "delete_empty_chapter": {
        if (!before || !chapters.has(operation.id)) throw new InvalidBudgetMutation("Unknown chapter to remove");
        if ([...items.values()].some((item) => item.chapterId === operation.id)) throw new InvalidBudgetMutation("Cannot remove a non-empty chapter");
        chapters.delete(operation.id);
        deletedChapters.add(operation.id);
        break;
      }
    }
  }

  // Resolve unit prices after all operations: an agent price field must not override its breakdown.
  for (const [id, price] of breakdownPrices) {
    const item = items.get(id)!;
    if (price === null) {
      if (item.price > 0) throw new InvalidBudgetMutation("Incomplete breakdown cannot replace a confirmed price");
      pendingPrices.add(id);
    } else {
      items.set(id, { ...item, price });
      if (price > 0) pendingPrices.delete(id);
    }
  }

  if (vatPending) document.ivaPending = true;
  else delete document.ivaPending;
  const after = normalize({ ...document, chapters: [...chapters.values()], items: [...items.values()] }, budgetId);
  const warnings: { code: "vat_pending" | "quantity_pending" | "price_pending"; itemId?: string; itemLabel?: string }[] = [];
  if (vatPending) warnings.push({ code: "vat_pending" });
  for (const item of after.items) {
    // The existing editor treats zero-quantity or zero-price lines as unquoted.
    const target = { itemId: item.id, itemLabel: [item.code, item.title].filter(Boolean).join(" ") };
    if (pendingQuantities.has(item.id) || item.quantity === 0) warnings.push({ code: "quantity_pending", ...target });
    if (pendingPrices.has(item.id) || item.price === 0) warnings.push({ code: "price_pending", ...target });
  }
  const changes = [];
  const detailKeys = ["number", "name", "clientName", "address", "date", "ivaPct", "ivaIncluded", "intro", "terms", "payment"] as const;
  for (const field of detailKeys) if (before ? before[field] !== after[field] : after[field] !== "") {
    changes.push({ entity: "budget", id: budgetId, field, before: before?.[field] ?? null, after: after[field] });
  }
  if (before && Boolean(before.ivaPending) !== Boolean(after.ivaPending)) {
    changes.push({ entity: "budget", id: budgetId, field: "ivaPending", before: Boolean(before.ivaPending), after: Boolean(after.ivaPending) });
  }
  for (const [entity, oldRows, newRows] of [["chapter", before?.chapters ?? [], after.chapters], ["item", before?.items ?? [], after.items]] as const) {
    const old = new Map<string, Budget["chapters"][number] | Budget["items"][number]>(oldRows.map((row) => [row.id, row]));
    for (const row of newRows) {
      const previous = old.get(row.id) ?? null;
      if (JSON.stringify(previous) !== JSON.stringify(row)) changes.push({ entity, id: row.id, before: previous, after: row });
      old.delete(row.id);
    }
    for (const [id, row] of old) changes.push({ entity, id, before: row, after: null });
  }
  if (!changes.length) throw new InvalidBudgetMutation("Proposal does not change the budget");
  const previous = before ? totals(before) : null;
  const proposed = totals(after);
  return { document: after, review: { changes, warnings, totals: { before: previous, after: proposed,
    totalDelta: round2(proposed.total - (previous?.total ?? 0)), provisional: warnings.length > 0 } } };
}
