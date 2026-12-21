import { budgetItemSchema, InvalidBudgetMutation, normalizeBudgetDocument } from "./budget-service-domain";

/** Restore the editable content, keeping the item's current ID, chapter and position. */
export function restoreBudgetItem(saved: unknown, budgetId: string, itemId: string, historical: unknown) {
  const current = normalizeBudgetDocument(saved, budgetId);
  const item = current.items.find((row) => row.id === itemId);
  const result = budgetItemSchema.safeParse(historical);
  if (!item || !result.success || result.data.id !== itemId) throw new InvalidBudgetMutation("Item revision does not match the current item");
  const previous = result.data;
  const restored = { ...previous, id: item.id, chapterId: item.chapterId, order: item.order, code: item.code };
  if (JSON.stringify(restored) === JSON.stringify(item)) return null;
  return { ...current, items: current.items.map((row) => row.id === itemId ? restored : row) };
}
