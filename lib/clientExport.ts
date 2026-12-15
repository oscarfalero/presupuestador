import { budgetSubtotal, budgetTotalWithIva, chapterSubtotal, isBudgetProvisional, itemAmount, round2 } from "./calc";
import type { Budget } from "./budget-types";

export interface ClientItemRow {
  code: string;
  title: string;
  description: string;
  um: string;
  quantity: number;
  price: number;
  amount: number;
}

export interface ClientChapter {
  number: number;
  title: string;
  items: ClientItemRow[];
  subtotal: number;
}

export interface ClientBudget {
  name: string;
  number: string;
  clientName: string;
  address: string;
  date: string;
  ivaPct: number;
  ivaIncluded: boolean;
  ivaPending?: true;
  provisional?: true;
  intro: string;
  terms: string;
  payment: string;
  subtotal: number;
  vatAmount: number;
  total: number;
  chapters: ClientChapter[];
}

/**
 * Client-safe export model. The internal `ItemBreakdown` (materials,
 * source URLs, labor rates, notes) is deliberately never mapped here,
 * so neither the Excel nor the PDF export can leak it.
 */
export function toClientBudget(budget: Budget): ClientBudget {
  const chapters = [...budget.chapters].sort((a, b) => a.order - b.order);
  const subtotal = budgetSubtotal(budget.items);
  return {
    name: budget.name,
    number: budget.number,
    clientName: budget.clientName,
    address: budget.address,
    date: budget.date,
    ivaPct: budget.ivaPct,
    ivaIncluded: budget.ivaIncluded ?? true,
    ...(budget.ivaPending ? { ivaPending: true as const } : {}),
    ...(isBudgetProvisional(budget) ? { provisional: true as const } : {}),
    intro: budget.intro,
    terms: budget.terms,
    payment: budget.payment,
    subtotal,
    vatAmount: (budget.ivaIncluded ?? true) ? round2(subtotal * (budget.ivaPct / 100)) : 0,
    total: budgetTotalWithIva(subtotal, budget.ivaPct, budget.ivaIncluded ?? true),
    chapters: chapters.map((ch, idx) => ({
      number: idx + 1,
      title: ch.title,
      items: budget.items
        .filter((i) => i.chapterId === ch.id)
        .sort((a, b) => a.order - b.order)
        .map((i) => ({
          code: i.code,
          title: i.title,
          description: i.description,
          um: i.um,
          quantity: i.quantity,
          price: i.price,
          amount: itemAmount(i),
        })),
      subtotal: chapterSubtotal(budget.items, ch.id),
    })),
  };
}
