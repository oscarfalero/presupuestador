import type { Budget } from "./budget-types";
import type { BudgetMutation } from "./budget-service-domain";

export interface VersionedRow {
  id: string;
  version: number;
  legacy_position: number | null;
  document: Budget;
}

export type BudgetBootPage = { mode: "legacy"; userId: string } | {
  mode: "versioned";
  userId: string;
  accountId: string;
  rows: VersionedRow[];
  after: string | null;
};

export interface PendingBudget {
  baseVersion: number | null;
  draft: Budget | null;
  sent?: BudgetMutation;
  blocked?: "conflict" | "invalid";
}

export function stageBudget(previous: PendingBudget | undefined, baseVersion: number | null, draft: Budget | null) {
  if (!draft && (previous?.baseVersion ?? baseVersion) === null && !previous?.sent) return undefined;
  if (previous?.blocked === "invalid") return { baseVersion: previous.baseVersion, draft };
  return previous ? { ...previous, draft } : { baseVersion, draft };
}

export function nextBudgetMutation(id: string, entry: PendingBudget, makeId: () => string): BudgetMutation | undefined {
  if (entry.blocked) return undefined;
  if (entry.sent) return entry.sent;
  const identity = { budgetId: id, operationId: makeId() };
  if (!entry.draft) return entry.baseVersion === null ? undefined :
    { ...identity, action: "delete", expectedVersion: entry.baseVersion };
  const document = { ...entry.draft };
  return entry.baseVersion === null
    ? { ...identity, action: "create", document }
    : { ...identity, action: "update", expectedVersion: entry.baseVersion, document };
}

export function acknowledgeBudget(entry: PendingBudget, sent: BudgetMutation, version: number): PendingBudget | undefined {
  if (sent.action === "delete") return entry.draft ? { ...entry, blocked: "conflict" } : undefined;
  if (entry.draft === sent.document || JSON.stringify(entry.draft) === JSON.stringify(sent.document)) return undefined;
  return { baseVersion: version, draft: entry.draft };
}

/** Snapshot order is used only for legacy hydration; user-visible sorting remains in the editor. */
export function orderVersionedRows(rows: VersionedRow[]) {
  return [...rows].sort((a, b) => {
    const diff = (a.legacy_position ?? Number.MAX_SAFE_INTEGER) - (b.legacy_position ?? Number.MAX_SAFE_INTEGER);
    if (diff) return diff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export interface BudgetChangeHint { id: string; version: number }

export function parseBudgetChangeHint(value: unknown): BudgetChangeHint | undefined {
  if (!value || typeof value !== "object") return;
  const { id, version } = value as Partial<BudgetChangeHint>;
  if (typeof id === "string" && id.length > 0 && id.length <= 255 &&
      typeof version === "number" && Number.isSafeInteger(version) && version > 0) return { id, version };
}

/** A notification is only a hint; decisions use the authorized read. */
export function reconcileBudgetVersion(known: number | undefined, remote: number | undefined, pending?: PendingBudget) {
  if (remote !== undefined && remote < (known ?? 0)) return "ignore";
  if (pending) {
    if ((remote ?? null) === pending.baseVersion) return "ignore";
    // A previous POST may have committed even if its response was lost. Replay
    // its original operation before deciding whether this is another writer.
    return pending.sent && !pending.blocked ? "replay" : "conflict";
  }
  if (known === remote) return "ignore";
  return remote === undefined ? "remove" : "replace";
}

export async function fetchBudgetPage(params?: URLSearchParams, signal?: AbortSignal): Promise<BudgetBootPage> {
  const response = await fetch(params ? `/api/budget-sync?${params}` : "/api/budget-sync", { cache: "no-store", signal });
  if (!response.ok) throw new Error("Budget snapshot not available");
  return await response.json() as BudgetBootPage;
}