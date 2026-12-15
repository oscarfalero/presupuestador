import { z } from "zod";
import { budgetIdSchema, budgetItemSchema, InvalidBudgetMutation, normalizeBudgetDocument } from "./budget-service-domain";
import { proposalOperations } from "./budget-proposal-domain";

export const assistantEdit = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), operations: proposalOperations }),
  z.strictObject({ kind: z.literal("update"), operations: proposalOperations }),
  z.strictObject({ kind: z.literal("restore_item"), itemId: budgetIdSchema, version: z.number().int().positive().nullable() }),
]);
export const assistantReply = z.strictObject({ message: z.string().trim().min(1).max(2000), edit: assistantEdit.nullable() });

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

/** Small deterministic walkthrough, gated to a local dev server. It isn't a model. */
export function localAssistantReply(message: string, items: readonly { id: string; title: string }[], locale: "es" | "en"):
  z.infer<typeof assistantReply> {
  const create = /^(?:crea (?:un )?presupuesto llamado|create (?:a )?budget named)\s+(.+)$/i.exec(message.trim());
  if (create) return { message: "Demo", edit: { kind: "create", operations: [{ op: "set_details", fields: { name: create[1] } }] } };
  const update = /^(?:cambia (?:la cantidad de )?|change (?:the quantity of )?)(.+?)\s+(?:a|to)\s+(\d+(?:[.,]\d+)?)(?:\s*[^\d\s]+)?[.!]?$/i.exec(message);
  const restore = /^(?:deja (?:la partida )?)(.+?) como estaba(?: antes)?[.!]?$|^restore (?:the item )?(.+?)[.!]?$/i.exec(message);
  const normalize = (text: string) => text.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const target = update?.[1] ?? restore?.[1] ?? restore?.[2];
  const candidates = target ? items.filter((item) => normalize(item.title) === normalize(target)) : [];
  if (candidates.length === 1) {
    const item = candidates[0];
    if (update) return { message: "Demo", edit: { kind: "update", operations: [
      { op: "update_item", id: item.id, fields: { quantity: Number(update[2].replace(",", ".")) } },
    ] } };
    return { message: "Demo", edit: { kind: "restore_item", itemId: item.id, version: null } };
  }
  return { message: locale === "es" ? 'En este demo, prueba «Cambia Pintar paredes a 18 m²» o «Deja Pintar paredes como estaba antes» dentro del presupuesto de prueba. Desde el listado, escribe «Crea un presupuesto llamado Prueba».'
    : 'In this demo, once you open the sample budget, try “Change Pintar paredes to 18 m²” or “Restore Pintar paredes”. From the list, try “Create a budget named Test”.', edit: null };
}
