import { z } from "zod";
import { budgetIdSchema, InvalidBudgetMutation, prepareBudgetMutation } from "./budget-service-domain";
import { createBudget, type Budget, UNITS } from "./budget-types";
import { budgetSubtotal, budgetTotalWithIva, round2 } from "./calc";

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
const operation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_details"), fields: details }),
  z.strictObject({ op: z.literal("add_chapter"), id: budgetIdSchema, title }),
  z.strictObject({ op: z.literal("rename_chapter"), id: budgetIdSchema, title }),
  z.strictObject({ op: z.literal("add_item"), id: budgetIdSchema, chapterId: budgetIdSchema, ...itemFields }),
  z.strictObject({ op: z.literal("update_item"), id: budgetIdSchema, fields: z.strictObject(itemFields).partial() }),
]);
export const proposalOperations = z.array(operation).min(1).max(100);
export const proposalRequest = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), operations: proposalOperations }),
  z.strictObject({ kind: z.literal("update"), budgetId: budgetIdSchema, baseVersion: z.number().int().positive(), operations: proposalOperations }),
]);
export type ProposalRequest = z.infer<typeof proposalRequest>;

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
export function prepareBudgetProposal(input: ProposalRequest, budgetId: string, saved?: unknown) {
  const before = input.kind === "update" ? normalize(saved, budgetId) : null;
  const document = before ? { ...before } : createBudget({ id: budgetId, ivaPct: 0 });
  const chapters = new Map(document.chapters.map((row) => [row.id, row]));
  const items = new Map(document.items.map((row) => [row.id, row]));
  const counts = new Map<string, number>();
  for (const item of items.values()) counts.set(item.chapterId, (counts.get(item.chapterId) ?? 0) + 1);
  let vatPending = !before || before.ivaPending === true;
  const pendingQuantities = new Set<string>();
  const pendingPrices = new Set<string>();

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
        if (chapters.has(operation.id)) throw new InvalidBudgetMutation("Chapter ID already exists");
        chapters.set(operation.id, { id: operation.id, title: operation.title, order: chapters.size });
        break;
      case "rename_chapter": {
        const chapter = chapters.get(operation.id);
        if (!chapter) throw new InvalidBudgetMutation("Unknown chapter ID");
        chapters.set(operation.id, { ...chapter, title: operation.title });
        break;
      }
      case "add_item": {
        const { id, chapterId, title, description, um, quantity, price } = operation;
        if (!chapters.has(chapterId) || items.has(id)) throw new InvalidBudgetMutation("Unknown chapter or duplicate item ID");
        const order = counts.get(chapterId) ?? 0;
        counts.set(chapterId, order + 1);
        items.set(id, { id, chapterId, order, code: "", title, description, um, quantity: quantity ?? 0, price: price ?? 0 });
        if (quantity === null) pendingQuantities.add(id);
        if (price === null) pendingPrices.add(id);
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
      }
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
    }
  }
  if (!changes.length) throw new InvalidBudgetMutation("Proposal does not change the budget");
  const previous = before ? totals(before) : null;
  const proposed = totals(after);
  return { document: after, review: { changes, warnings, totals: { before: previous, after: proposed,
    totalDelta: round2(proposed.total - (previous?.total ?? 0)), provisional: warnings.length > 0 } } };
}
