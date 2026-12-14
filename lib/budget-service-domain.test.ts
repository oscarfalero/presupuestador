import { describe, expect, it } from "vitest";
import { createBudget, type BudgetItem } from "./budget-types";
import { InvalidBudgetMutation, prepareBudgetMutation } from "./budget-service-domain";
import { budgetSubtotal, budgetTotalWithIva } from "./calc";
import { toClientBudget } from "./clientExport";

const identity = { budgetId: "legacy-budget", operationId: "67000000-0000-4000-8000-000000000001" };
const item: BudgetItem = {
  id: "item", chapterId: "chapter", order: 20, code: "forged", title: "Fit", description: "",
  um: "ud", quantity: 3, price: 2.45,
  breakdown: { materials: [], labor: { hours: 2, ratePerHour: 14 }, otherCost: 0, notes: "internal" },
};
const document = createBudget({ id: identity.budgetId, chapters: [{ id: "chapter", order: 9, title: "Bath" }], items: [item] });

const create = { ...identity, action: "create", document };

describe("prepareBudgetMutation", () => {
  it("renumbers from order, discards browser timestamps, and preserves calculations and private costs", () => {
    const mutation = prepareBudgetMutation({ ...create, document: { ...document, updatedAt: "forged" } });
    if (mutation.action !== "create") throw new Error("expected create");
    const saved = mutation.document;
    expect(saved).not.toHaveProperty("createdAt");
    expect(saved).not.toHaveProperty("updatedAt");
    expect(saved.chapters[0].order).toBe(0);
    expect(saved.items[0]).toMatchObject({ order: item.order, code: "1.1", breakdown: item.breakdown });
    const subtotal = budgetSubtotal(saved.items);
    expect(subtotal).toBe(7.35);
    expect(budgetTotalWithIva(subtotal, saved.ivaPct, saved.ivaIncluded)).toBe(8.89);
    expect(toClientBudget(saved).chapters[0].items[0]).not.toHaveProperty("breakdown");
  });

  it.each([
    { ...create, accountId: "forged" },
    { ...create, budgetId: "wrong" },
    { ...create, document: { ...document, items: [{ ...item, chapterId: "unknown" }] } },
    { ...create, document: { ...document, items: [item, item] } },
    { ...create, document: { ...document, items: [{ ...item, price: Infinity }] } },
    { ...create, document: { ...document, items: [{ ...item, quantity: -1 }] } },
    { ...create, document: { ...document, items: [{ ...item, price: Number.MAX_SAFE_INTEGER }] } },
    { ...create, document: { ...document, ivaPct: 200 } },
    { ...create, action: "update", expectedVersion: 0 },
    { ...create, action: "delete", expectedVersion: 1 },
  ])("rejects invalid writes", (input) => {
    expect(() => prepareBudgetMutation(input)).toThrow(InvalidBudgetMutation);
  });

  it("accepts a version-bound delete and preserves explicit zero prices", () => {
    const deletion = { ...identity, action: "delete", expectedVersion: 2 };
    expect(prepareBudgetMutation(deletion)).toEqual(deletion);
    const result = prepareBudgetMutation({ ...create, document: { ...document, items: [{ ...item, price: 0 }] } });
    expect(result).toMatchObject({ document: { items: [{ price: 0 }] } });
  });
});
