import { describe, expect, it } from "vitest";
import { createBudget } from "./budget-types";
import {
  acknowledgeBudget, nextBudgetMutation, orderVersionedRows, parseBudgetChangeHint,
  reconcileBudgetVersion, stageBudget, type PendingBudget,
} from "./versioned-sync";

const original = createBudget({ id: "legacy-link", name: "Draft" });
const op = () => "68000000-0000-4000-8000-000000000001";

describe("versioned realtime", () => {
  it("takes only the ID and version from a notification and rejects invalid hints", () => {
    expect(parseBudgetChangeHint({ id: "legacy-link", version: 3, document: original }))
      .toEqual({ id: "legacy-link", version: 3 });
    for (const payload of [null, {}, { id: "", version: 3 }, { id: "a", version: "3" }, { id: "a", version: 0 }, { id: "a", version: 1.5 }]) {
      expect(parseBudgetChangeHint(payload)).toBeUndefined();
    }
  });

  it("ignores old or duplicate reads and applies confirmed creates, updates and deletions", () => {
    expect(reconcileBudgetVersion(3, 2)).toBe("ignore");
    expect(reconcileBudgetVersion(3, 3)).toBe("ignore");
    expect(reconcileBudgetVersion(3, 4)).toBe("replace");
    expect(reconcileBudgetVersion(undefined, 1)).toBe("replace");
    expect(reconcileBudgetVersion(3, undefined)).toBe("remove");
    expect(reconcileBudgetVersion(undefined, undefined)).toBe("ignore");
  });

  it("protects unsent drafts, even if a reconnect already saw the newer version", () => {
    const pending = { baseVersion: 2, draft: original };
    expect(reconcileBudgetVersion(3, 3, pending)).toBe("conflict");
    expect(reconcileBudgetVersion(2, undefined, pending)).toBe("conflict");
    expect(reconcileBudgetVersion(2, 2, pending)).toBe("ignore");
    expect(reconcileBudgetVersion(undefined, undefined, { ...pending, baseVersion: null })).toBe("ignore");
  });

  it("lets the idempotent write receipt settle a notification racing a sent draft", () => {
    const draft = { baseVersion: 2, draft: original };
    const sent = nextBudgetMutation(original.id, draft, op)!;
    const inFlight = { ...draft, sent };
    expect(reconcileBudgetVersion(2, 3, inFlight)).toBe("replay");
    expect(nextBudgetMutation(original.id, inFlight, () => "wrong")).toBe(sent);
    expect(reconcileBudgetVersion(3, 3, acknowledgeBudget(inFlight, sent, 3))).toBe("ignore");
  });
});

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
