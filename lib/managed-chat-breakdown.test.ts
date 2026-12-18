import { describe, expect, it } from "vitest";
import { proposalOperations } from "./budget-proposal-domain";
import { toClientBudget } from "./clientExport";
import { ManagedBreakdownMismatch, managedBudgetContext, managedReply, prepareManagedBudget } from "./managed-chat-breakdown";

const item = { op: "add_item", id: "paint", chapterId: "finishes", title: "Paint walls", description: "Two coats", um: "m2", quantity: 20, price: null } as const;
const chapter = { op: "add_chapter", id: "finishes", title: "Finishes" } as const;
const detail = { op: "set_item_breakdown" as const, id: "paint", applyToPrice: true, breakdown: {
  materials: [{ id: "paint-1", description: "Paint", quantity: 0.5, price: 19, sourceLabel: "PRIVATE: fixture.xlsx, Sheet1 B4",
    sourceUrl: "https://example.test/vendor" }], labor: { hours: 0.1, ratePerHour: 20 }, otherCost: 1,
  notes: "PRIVATE: 0.5 L per m²; labor is estimated at 6 minutes.",
} };
function quote(...ops: unknown[]) {
  const { edit } = managedReply.parse({ message: "Test quote", edit: { kind: "create", operations: [chapter, ...ops] } });
  if (edit?.kind !== "create") throw new Error("Expected a creation");
  return edit;
}

describe("agent's private unit-price breakdown", () => {
  it("calculates one unit on the server and excludes internal sources from exports", () => {
    const result = prepareManagedBudget(quote(item, detail), "test-budget");
    expect(result.document.items[0]).toMatchObject({ price: 12.5, quantity: 20, breakdown: detail.breakdown });
    expect(result.review.totals.after.subtotal).toBe(250);
    expect(JSON.stringify(toClientBudget(result.document))).not.toMatch(/PRIVATE:|example\.test\/vendor|breakdown/);
    expect(managedBudgetContext({ ...result.document, clientName: "Customer", address: "Private address" })).toMatchObject({
      breakdownsIncluded: true, items: [{ id: "paint", breakdown: detail.breakdown }],
    });
    expect(managedBudgetContext(result.document)).not.toHaveProperty("clientName");
    expect(managedBudgetContext(result.document)).not.toHaveProperty("address");
  });

  it("rejects a confirmed price without a breakdown and allows an unpriced item", () => {
    expect(() => prepareManagedBudget(quote({ ...item, price: 12.5 }), "test-budget")).toThrow(ManagedBreakdownMismatch);
    expect(prepareManagedBudget(quote(item), "test-budget").review.warnings).toContainEqual(expect.objectContaining({ code: "price_pending" }));
  });

  it("applies a completed breakdown to an existing zero-price item even when an old session sends applyToPrice:false", () => {
    const first = prepareManagedBudget(quote(item), "test-budget");
    const next = prepareManagedBudget({ kind: "update", budgetId: "test-budget", baseVersion: 1,
      operations: [{ ...detail, applyToPrice: false }, { op: "update_item", id: "paint", fields: { price: 13 } }],
    }, "test-budget", first.document);
    expect(first.document.items[0].price).toBe(0);
    expect(next.document.items[0]).toMatchObject({ price: 12.5, breakdown: detail.breakdown });
    expect(next.review.totals.after.subtotal).toBe(250);
    expect(next.review.warnings).not.toContainEqual(expect.objectContaining({ code: "price_pending" }));
  });

  it("recalculates an existing price from revised components without any apply flag", () => {
    const first = prepareManagedBudget(quote(item, detail), "test-budget");
    const next = prepareManagedBudget({ kind: "update", budgetId: "test-budget", baseVersion: 1,
      operations: [{ op: "set_item_breakdown", id: "paint", priceStatus: "calculated",
        breakdown: { ...detail.breakdown, otherCost: 1.5, notes: "Requested adjustment of 0.50 €/m² in other costs." } }],
    }, "test-budget", first.document);
    expect(next.document.items[0].price).toBe(13);
    expect(next.review.totals.after.subtotal).toBe(260);
  });

  it("stores tentative components without quoting a partial sum or replacing a confirmed price", () => {
    const pending = { ...detail, priceStatus: "pending" as const };
    const first = prepareManagedBudget(quote(item, pending), "test-budget");
    expect(first.document.items[0]).toMatchObject({ price: 0, breakdown: detail.breakdown });
    expect(first.review.warnings).toContainEqual(expect.objectContaining({ code: "price_pending" }));
    const confirmed = prepareManagedBudget(quote(item, detail), "test-budget");
    expect(() => prepareManagedBudget({ kind: "update", budgetId: "test-budget", baseVersion: 1, operations: [pending] },
      "test-budget", confirmed.document)).toThrow("Incomplete breakdown cannot replace a confirmed price");
  });

  it("consolidates supply and installation into one priced item without counting installation twice", () => {
    const sourceUrl = "https://shop.example.test/p/toallero";
    const breakdown = { materials: [{ id: "material", description: "Toallero", quantity: 1, price: 90.13, sourceLabel: "Precio neto", sourceUrl }],
      labor: { hours: 0, ratePerHour: 0 }, otherCost: 20, notes: "Suministro." };
    const rail = { ...item, title: "Toallero", um: "ud", quantity: 1 };
    const installChapter = { op: "add_chapter", id: "install", title: "Instalación" };
    const install = { ...rail, id: "install-item", chapterId: "install", title: "Instalación del toallero" };
    const crew = { hours: 3, ratePerHour: 64 };
    const saved = prepareManagedBudget(quote(rail, { ...detail, breakdown }, installChapter, install,
      { ...detail, id: "install-item", breakdown: { materials: [], labor: crew, otherCost: 0, notes: "Oficial y ayudante." } }), "test-budget");
    const consolidated = prepareManagedBudget({ kind: "update", budgetId: "test-budget", baseVersion: 2, operations: [
      { ...detail, breakdown: { ...breakdown, labor: crew } },
      { op: "delete_item", id: "install-item" },
      { op: "delete_empty_chapter", id: "install" },
    ] }, "test-budget", saved.document);
    expect(consolidated.document.chapters.map(({ id }) => id)).toEqual(["finishes"]);
    expect(consolidated.document.items).toMatchObject([{ id: "paint", price: 302.13, code: "1.1", breakdown: { ...breakdown, labor: crew } }]);
    expect(consolidated.review.totals).toMatchObject({ before: { subtotal: 302.13 }, after: { subtotal: 302.13 }, totalDelta: 0 });
    expect(consolidated.review.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity: "item", id: "install-item", after: null }),
      expect.objectContaining({ entity: "chapter", id: "install", after: null }),
    ]));
    expect(saved.document.items).toHaveLength(2);
    expect(consolidated.document.ivaPending).toBe(true);
  });

  it("moves an item with its breakdown and only allows removing an empty chapter", () => {
    const secondChapter = { op: "add_chapter", id: "general", title: "General" };
    const existing = { ...item, id: "existing", chapterId: "general" };
    const before = prepareManagedBudget(quote(item, detail, secondChapter, existing), "test-budget").document;
    const edit = (operations: unknown[]) => {
      const parsed = managedReply.parse({ message: "Cambio", edit: { kind: "update", operations } }).edit;
      if (parsed?.kind !== "update") throw new Error("Expected an update");
      return prepareManagedBudget({ ...parsed, budgetId: "test-budget", baseVersion: 1 }, "test-budget", before);
    };
    expect(() => edit([{ op: "delete_empty_chapter", id: "finishes" }])).toThrow("Cannot remove a non-empty chapter");
    expect(() => edit([{ op: "move_item", id: "paint", toChapterId: "missing" }])).toThrow("Invalid item move");
    expect(() => edit([{ op: "delete_item", id: "missing" }])).toThrow("Unknown item to remove");
    const moved = edit([{ op: "move_item", id: "paint", toChapterId: "general" }, { op: "delete_empty_chapter", id: "finishes" }]);
    expect(moved.document.items).toMatchObject([{ id: "existing", code: "1.1" },
      { id: "paint", chapterId: "general", code: "1.2", price: 12.5, quantity: 20, breakdown: detail.breakdown }]);
    expect(before.items[0].chapterId).toBe("finishes");
    for (const op of ["move_item", "delete_item", "delete_empty_chapter"]) {
      expect(proposalOperations.safeParse([{ op, id: "paint", ...(op === "move_item" ? { toChapterId: "general" } : {}) }]).success).toBe(false);
    }
  });

  it("keeps existing manual details when only quantity changes", () => {
    const first = prepareManagedBudget(quote(item, detail), "test-budget");
    const next = prepareManagedBudget({ kind: "update", budgetId: "test-budget", baseVersion: 1,
      operations: [{ op: "update_item", id: "paint", fields: { quantity: 18 } }],
    }, "test-budget", first.document);
    expect(next.document.items[0]).toMatchObject({ quantity: 18, price: 12.5, breakdown: detail.breakdown });
  });

  it("reports when internal breakdowns were omitted for size without losing the bill of quantities", () => {
    const first = prepareManagedBudget(quote(item, detail), "test-budget");
    const line = first.document.items[0];
    const projected = managedBudgetContext({ ...first.document,
      items: [{ ...line, breakdown: { ...line.breakdown, notes: "large ".repeat(4500) } }],
    });
    expect(projected).toMatchObject({ breakdownsIncluded: false, items: [{ id: "paint", price: 12.5 }] });
    expect(projected?.items[0]).not.toHaveProperty("breakdown");
  });

  it("rejects unsafe URLs and keeps the historical proposal API unchanged", () => {
    for (const sourceUrl of ["javascript:alert(1)", "not-a-url", "https://user:pass@example.test/"]) {
      const breakdown = { ...detail.breakdown, materials: [{ ...detail.breakdown.materials[0], sourceUrl }] };
      expect(() => quote(item, { ...detail, breakdown })).toThrow();
    }
    expect(proposalOperations.safeParse([detail]).success).toBe(false);
  });
});
