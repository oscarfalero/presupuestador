import { describe, expect, it } from "vitest";
import { createBudget, type BudgetItem } from "./budget-types";
import { budgetListEntry, filterBudgetList, summarizeBudgetList } from "./budget-list";

const item: BudgetItem = { id: "item", chapterId: "chapter", order: 0, code: "1.1", title: "Partida", description: "", um: "ud", quantity: 2, price: 10 };

function entries() {
  return [
    budgetListEntry(createBudget({ number: "2026-001", name: "Reforma de baño", clientName: "Cristina Álvarez", items: [item] })),
    budgetListEntry(createBudget({ number: "2026-002", name: "Terraza", ivaIncluded: false, items: [item] })),
    budgetListEntry(createBudget({ number: "2026-003", name: "Reforma exterior", clientName: "José", items: [item, { ...item, price: 0 }, { ...item, quantity: 0 }] })),
    budgetListEntry(createBudget({ number: "2026-004", ivaPending: true, items: [item] })),
    budgetListEntry(createBudget({ number: "2026-005" })),
  ];
}

describe("budget list", () => {
  it("preserves the displayed provisional figures in the accumulated amount and counts them for labeling", () => {
    const rows = entries();
    expect(rows.map((row) => row.total)).toEqual([24.2, 20, 24.2, 24.2, 0]);
    expect(rows.map(({ unpriced, empty, pendingVat, provisional }) => [unpriced, empty, pendingVat, provisional])).toEqual([
      [0, false, false, false], [0, false, false, false], [2, false, false, true], [0, false, true, true], [0, true, false, true],
    ]);
    expect(summarizeBudgetList(rows)).toEqual({ count: 5, complete: 2, review: 3, accumulated: 92.6 });
    expect(summarizeBudgetList([])).toEqual({ count: 0, complete: 0, review: 0, accumulated: 0 });
  });

  it("combines the status filter with case- and accent-insensitive search across budget fields", () => {
    const rows = entries();
    expect(filterBudgetList(rows, "all", "  ALVAREZ    baño  2026-001 ")).toEqual([rows[0]]);
    expect(filterBudgetList(rows, "complete", "reforma")).toEqual([rows[0]]);
    expect(filterBudgetList(rows, "warning", "jose")).toEqual([rows[2]]);
    expect(filterBudgetList(rows, "warning", "  ")).toEqual(rows.slice(2));
    expect(filterBudgetList(rows, "complete", "jose")).toEqual([]);
  });
});
