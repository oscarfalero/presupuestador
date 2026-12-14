import { describe, expect, it } from "vitest";
import { createBudget } from "./budget-types";
import { acknowledgeBudget, nextBudgetMutation, orderVersionedRows, stageBudget, type PendingBudget } from "./versioned-sync";

const original = createBudget({ id: "legacy-link", name: "Draft" });
const op = () => "68000000-0000-4000-8000-000000000001";

describe("versioned outbox", () => {
  it("creates a new budget, but a create removed before transmission is a no-op", () => {
    const entry = stageBudget(undefined, null, original)!;
    expect(nextBudgetMutation(original.id, entry, op)).toMatchObject({ action: "create", document: original });
    expect(stageBudget(entry, null, null)).toBeUndefined();
  });

  it("retries the exact operation after a reload and keeps its original expected version", () => {
    const entry = stageBudget(undefined, 2, original)!;
    const sent = nextBudgetMutation(original.id, entry, op)!;
    const restored = JSON.parse(JSON.stringify({ ...entry, sent })) as PendingBudget;
    expect(nextBudgetMutation(original.id, restored, () => "wrong")).toEqual(sent);
    expect(sent).toMatchObject({ action: "update", expectedVersion: 2 });
    expect(acknowledgeBudget(restored, sent, 3)).toBeUndefined();
  });

  it("chains edits or deletion made while an earlier create is pending", () => {
    const started = stageBudget(undefined, null, original)!;
    const sent = nextBudgetMutation(original.id, started, op)!;
    const newerDraft = { ...original, name: "More recent" };
    const later = stageBudget({ ...started, sent }, null, newerDraft)!;
    expect(nextBudgetMutation(original.id, later, op)).toBe(sent);
    expect(acknowledgeBudget(later, sent, 1)).toEqual({ baseVersion: 1, draft: newerDraft });
    const removed = stageBudget(later, null, null)!;
    expect(nextBudgetMutation(original.id, acknowledgeBudget(removed, sent, 1)!, op)).toMatchObject({ action: "delete", expectedVersion: 1 });
  });

  it("does not rebase a conflicting edit when a newer remote version becomes known", () => {
    const entry: PendingBudget = { baseVersion: 2, draft: original, blocked: "conflict" };
    const newer = { ...original, name: "After conflict" };
    const edit = stageBudget(entry, 9, newer)!;
    expect(edit).toEqual({ baseVersion: 2, draft: newer, blocked: "conflict" });
    expect(nextBudgetMutation(original.id, edit, op)).toBeUndefined();
  });

  it("hydrates old rows in their original persisted order before unranked rows", () => {
    const byOrder = orderVersionedRows([
      { id: "new", version: 1, legacy_position: null, document: original },
      { id: "a", version: 1, legacy_position: 2, document: original },
      { id: "z", version: 1, legacy_position: 1, document: original },
    ]);
    expect(byOrder.map((row) => row.id)).toEqual(["z", "a", "new"]);
  });
});
