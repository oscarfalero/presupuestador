import type { BudgetScope } from "./sync-status";

export type BudgetVersion = { version: number; createdAt: string | null; channel: string };
export type BudgetHistoryPage = {
  versions: BudgetVersion[];
  currentVersion: number;
  nextBefore: number | null;
};
export type BudgetRestore = { id: string; sourceVersion: number; expectedVersion: number; operationId: string };

function scopeHeaders(scope: BudgetScope) {
  return { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
}

export async function fetchBudgetHistory(scope: BudgetScope, id: string, before?: number): Promise<BudgetHistoryPage> {
  const query = new URLSearchParams({ id });
  if (before !== undefined) query.set("before", String(before));
  const response = await fetch(`/api/budget-versions?${query}`, {
    headers: scopeHeaders(scope), cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Could not load budget history");
  return response.json();
}

export async function restoreBudgetVersion(scope: BudgetScope, operation: BudgetRestore) {
  const response = await fetch("/api/budget-versions", {
    method: "POST",
    headers: { ...scopeHeaders(scope), "Content-Type": "application/json" },
    body: JSON.stringify(operation),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 409 || response.status === 412) return { status: "conflict" } as const;
  if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
    return { status: "rejected" } as const;
  }
  if (!response.ok) throw new Error("Restore outcome unknown");
  const result = await response.json();
  if (result?.status !== "applied" || typeof result.version !== "number" || !Number.isSafeInteger(result.version) || result.version < 1) {
    throw new Error("Invalid restore receipt");
  }
  return { status: "applied", version: result.version } as const;
}
