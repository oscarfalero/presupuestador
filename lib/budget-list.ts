import type { Budget } from "./budget-types";
import { budgetSubtotal, budgetTotalWithIva, isBudgetProvisional, isUnpriced, round2 } from "./calc";

export type BudgetListFilter = "all" | "complete" | "warning";

function searchText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function budgetListEntry(budget: Budget) {
  let unpriced = 0;
  let missingQuantity = false;
  for (const item of budget.items) {
    if (isUnpriced(item)) unpriced++;
    if (item.quantity === 0) missingQuantity = true;
  }
  const empty = budget.items.length === 0;
  const pendingVat = budget.ivaPending === true;
  return {
    budget,
    unpriced,
    missingQuantity,
    empty,
    pendingVat,
    provisional: isBudgetProvisional(budget),
    total: budgetTotalWithIva(budgetSubtotal(budget.items), budget.ivaPct, budget.ivaIncluded),
    searchable: searchText([budget.number, budget.name, budget.clientName].join(" ")),
  };
}

type BudgetListEntry = ReturnType<typeof budgetListEntry>;

export function summarizeBudgetList(entries: BudgetListEntry[]) {
  let review = 0;
  let accumulated = 0;
  for (const entry of entries) {
    if (entry.provisional) review++;
    accumulated += entry.total;
  }
  // Includes displayed provisional figures: the list labels the aggregate accordingly.
  return { count: entries.length, complete: entries.length - review, review, accumulated: round2(accumulated) };
}

export function filterBudgetList(entries: BudgetListEntry[], filter: BudgetListFilter, query: string) {
  const terms = searchText(query).split(/\s+/).filter(Boolean);
  return entries.filter((entry) => (
    (filter === "all" || entry.provisional === (filter === "warning")) &&
    terms.every((term) => entry.searchable.includes(term))
  ));
}
