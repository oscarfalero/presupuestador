import { z } from "zod";
import { type Budget, UNITS } from "./budget-types";
import { breakdownTotal, budgetSubtotal, budgetTotalWithIva, renumber } from "./calc";

export const budgetIdSchema = z.string().min(1).max(255).refine((id) => !id.includes("\0"));
const text = z.string().max(100_000);
const amount = z.number().min(0).max(Number.MAX_SAFE_INTEGER);
const order = z.number().int().min(0);
const material = z.strictObject({
  id: budgetIdSchema, description: text, quantity: amount, price: amount,
  sourceUrl: text.optional(), sourceLabel: text.optional(),
});
const breakdown = z.strictObject({
  materials: z.array(material).max(5_000),
  labor: z.strictObject({ hours: amount, ratePerHour: amount }),
  otherCost: amount,
  notes: text,
});
const chapter = z.strictObject({ id: budgetIdSchema, order, title: text });
export const budgetItemSchema = z.strictObject({
  id: budgetIdSchema, chapterId: budgetIdSchema, order, code: text.default(""),
  title: text, description: text, um: z.enum(UNITS), quantity: amount, price: amount,
  breakdown: breakdown.optional(),
});
// Retain opaque top-level fields on legacy documents without trusting them for authorization.
const budget = z.looseObject({
  id: budgetIdSchema, number: text, name: text, clientName: text, address: text,
  date: z.union([z.iso.date(), z.literal("")]), ivaPct: amount.max(100), ivaIncluded: z.boolean(), ivaPending: z.boolean().optional(),
  intro: text, terms: text, payment: text,
  // Clients may pass a Budget, but these timestamps are owned by the database.
  createdAt: z.string().optional(), updatedAt: z.string().optional(),
  chapters: z.array(chapter).max(5_000), items: z.array(budgetItemSchema).max(5_000),
});
const identity = { budgetId: budgetIdSchema, operationId: z.uuid() };
const expectedVersion = z.number().int().positive();
const request = z.discriminatedUnion("action", [
  z.strictObject({ ...identity, action: z.literal("create"), document: budget }),
  z.strictObject({ ...identity, action: z.literal("update"), expectedVersion, document: budget }),
  z.strictObject({ ...identity, action: z.literal("delete"), expectedVersion }),
]);

export type BudgetMutation = z.input<typeof request>;

export class InvalidBudgetMutation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBudgetMutation";
  }
}

function checkUnique(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new InvalidBudgetMutation("Duplicate budget structure ID");
}

function safeMoney(value: number) {
  return Number.isSafeInteger(Math.round(value * 100));
}

function normalizeDocument(input: Budget, id: string) {
  if (input.id !== id) throw new InvalidBudgetMutation("Document ID does not match the budget ID");
  const chapterIds = new Set(input.chapters.map((chapter) => chapter.id));
  if (chapterIds.size !== input.chapters.length) throw new InvalidBudgetMutation("Duplicate chapter ID");
  checkUnique(input.items.map((item) => item.id));
  for (const item of input.items) {
    if (!chapterIds.has(item.chapterId)) throw new InvalidBudgetMutation("Item references an unknown chapter");
    if (item.breakdown) {
      checkUnique(item.breakdown.materials.map((material) => material.id));
      if (!safeMoney(breakdownTotal(item.breakdown))) throw new InvalidBudgetMutation("Breakdown total is out of range");
    }
  }
  // Remove rather than override: the DB knows whether a creation timestamp actually exists.
  const editable = { ...input };
  delete editable.createdAt;
  delete editable.updatedAt;
  const document = renumber(editable);
  const subtotal = budgetSubtotal(document.items);
  if (!safeMoney(subtotal) || !safeMoney(budgetTotalWithIva(subtotal, document.ivaPct, document.ivaIncluded))) {
    throw new InvalidBudgetMutation("Budget total is out of range");
  }
  if (new TextEncoder().encode(JSON.stringify(document)).byteLength > 2_000_000) {
    throw new InvalidBudgetMutation("Budget document is too large");
  }
  return document;
}

export function normalizeBudgetDocument(document: unknown, budgetId: string) {
  const parsed = budget.safeParse(document);
  if (!parsed.success) throw new InvalidBudgetMutation("Invalid budget document");
  return normalizeDocument(parsed.data, budgetId);
}

/** Validate at runtime before opening the database transaction; no UI/store dependency. */
export function prepareBudgetMutation(input: unknown) {
  const parsed = request.safeParse(input);
  if (!parsed.success) throw new InvalidBudgetMutation("Invalid budget mutation");
  const mutation = parsed.data;
  return mutation.action === "delete" ? mutation : {
    ...mutation, document: normalizeDocument(mutation.document, mutation.budgetId),
  };
}
