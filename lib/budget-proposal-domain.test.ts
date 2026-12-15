import { describe, expect, it } from "vitest";
import { prepareBudgetProposal, proposalRequest } from "./budget-proposal-domain";
import { createBudget } from "./budget-types";

const item = { op: "add_item", id: "paint", chapterId: "work", title: "Paint", description: "", um: "m2", quantity: 5, price: 10 };
const chapter = { op: "add_chapter", id: "work", title: "Work" };
const details = { op: "set_details", fields: { name: "Kitchen", ivaPct: 21 } };
const create = (operations: unknown[]) => proposalRequest.parse({ kind: "create", operations });
const update = (operations: unknown[]) => proposalRequest.parse({ kind: "update", budgetId: "budget", baseVersion: 4, operations });

describe("proposal previews", () => {
  it("computes typed diffs and rounded totals on the server", () => {
    const result = prepareBudgetProposal(create([details, chapter, item]), "budget");
    expect(result.review.warnings).toEqual([]);
    expect(result.review.totals).toEqual({ before: null, after: { subtotal: 50, total: 60.5 }, totalDelta: 60.5, provisional: false });
    expect(result.document.items[0]).toMatchObject({ id: "paint", code: "1.1" });
    expect(result.review.changes).toContainEqual({ entity: "budget", id: "budget", field: "name", before: null, after: "Kitchen" });
  });

  it("preserves the source and computes the change against a stable item ID", () => {
    const saved = prepareBudgetProposal(create([details, chapter, item]), "budget").document;
    const result = prepareBudgetProposal(update([{ op: "update_item", id: "paint", fields: { price: 12 } }]), "budget", saved);
    expect(saved.items[0].price).toBe(10);
    expect(result.review.changes).toEqual([expect.objectContaining({ entity: "item", id: "paint", before: expect.objectContaining({ price: 10 }), after: expect.objectContaining({ price: 12 }) })]);
    expect(result.review.totals).toMatchObject({ before: { total: 60.5 }, after: { total: 72.6 }, totalDelta: 12.1 });
  });

  it("marks unknown quantity, price and VAT without presenting final totals", () => {
    const result = prepareBudgetProposal(create([chapter, { ...item, price: null, quantity: null }]), "budget");
    expect(result.review.warnings).toEqual([
      { code: "vat_pending" }, { code: "quantity_pending", itemId: "paint", itemLabel: "1.1 Paint" },
      { code: "price_pending", itemId: "paint", itemLabel: "1.1 Paint" },
    ]);
    expect(result.review.totals.provisional).toBe(true);
    const resolved = prepareBudgetProposal(create([chapter, { ...item, price: null }, details,
      { op: "update_item", id: "paint", fields: { price: 10 } }]), "budget");
    expect(resolved.review.warnings).toEqual([]);
  });

  it("rejects unknown and duplicate IDs, no-ops, deletion, sending and company changes", () => {
    expect(() => prepareBudgetProposal(create([item]), "budget")).toThrow();
    expect(() => prepareBudgetProposal(create([chapter, chapter]), "budget")).toThrow();
    expect(() => prepareBudgetProposal(update([{ op: "set_details", fields: { name: "Original" } }]), "budget", createBudget({ id: "budget", name: "Original" }))).toThrow();
    for (const op of ["delete_item", "send_to_customer", "update_company"]) {
      expect(proposalRequest.safeParse({ kind: "create", operations: [{ op }] }).success).toBe(false);
    }
  });
});
