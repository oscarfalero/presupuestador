import { normalizeBudgetDocument } from "../../lib/budget-service-domain";
import type { Budget } from "../../lib/budget-types";
import { docsEqual } from "../../lib/cloud";
import { useSyncStore, type BudgetScope } from "../../lib/sync-status";
import { fetchBudgetPage, nextBudgetMutation } from "../../lib/versioned-sync";
import { useBudgetStore } from "../../lib/store";

const headers = (scope: BudgetScope) => ({ "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId });
const timed = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(15_000)]);

export function isCurrentDraftScope(scope: BudgetScope) {
  const state = useSyncStore.getState();
  return state.budgetReady && state.budgetScope === scope;
}

export function watchDraftScope(scope: BudgetScope, controller: AbortController) {
  if (!isCurrentDraftScope(scope)) controller.abort();
  return useSyncStore.subscribe(() => {
    if (!isCurrentDraftScope(scope)) controller.abort();
  });
}

export async function fetchDraftBudget(chatId: string, turnId: string, scope: BudgetScope, signal: AbortSignal) {
  const query = new URLSearchParams({ chat: chatId, draft: turnId });
  const response = await fetch(`/api/managed-chat?${query}`, { headers: headers(scope), cache: "no-store", signal: timed(signal) });
  if (response.redirected || response.status === 401 || response.status === 403) return { status: "forbidden" } as const;
  if (response.status === 404) return { status: "missing" } as const;
  if (!response.ok) throw new Error("Draft unavailable");
  const { draft } = await response.json() as { draft: unknown };
  return { status: "loaded", draft: normalizeBudgetDocument(draft, turnId) } as const;
}

export function serializeDraftCreate(turnId: string, draft: Budget) {
  if (draft.id !== turnId) throw new Error("Draft ID does not match the turn");
  // A null base is represented by a strict "create" mutation, with no wire version.
  const mutation = nextBudgetMutation(turnId, { baseVersion: null, draft }, () => turnId);
  if (mutation?.action !== "create") throw new Error("Expected a draft create");
  return JSON.stringify(mutation);
}

export async function postDraftCreate(body: string, scope: BudgetScope, signal: AbortSignal) {
  const response = await fetch("/api/budget-sync", {
    method: "POST",
    headers: { ...headers(scope), "Content-Type": "application/json" },
    body,
    signal: timed(signal),
  });
  if (response.redirected || response.status === 401 || response.status === 403) return { status: "forbidden" } as const;
  if (response.status === 400 || response.status === 413) return { status: "invalid" } as const;
  if (!response.ok && response.status !== 409) throw new Error("Save could not be confirmed");
  const { status, version } = await response.json() as { status?: string; version?: number };
  if (response.ok && status === "applied" && typeof version === "number" && Number.isSafeInteger(version) && version > 0) {
    return { status: "applied", version } as const;
  }
  if (response.status === 409) {
    if (status === "invalid") return { status: "invalid" } as const;
    if (status === "conflict" || status === "idempotency_conflict" || status === "not_found") return { status: "conflict" } as const;
  }
  throw new Error("Save could not be confirmed");
}

export async function syncReviewedBudget(id: string, scope: BudgetScope, signal: AbortSignal, minimumVersion = 0) {
  const page = await fetchBudgetPage(new URLSearchParams({ id }), timed(signal));
  signal.throwIfAborted();
  if (!isCurrentDraftScope(scope) || page.mode !== "versioned" || page.userId !== scope.userId || page.accountId !== scope.accountId) {
    throw new Error("Budget scope changed");
  }
  const row = page.rows.find((row) => row.id === id);
  if (!row) return false;
  if (row.version < minimumVersion) throw new Error("Budget read is behind its receipt");

  useSyncStore.getState().reportSavedBudget({ ...scope, id, version: row.version });
  // A stale local copy or pending conflict can have the same ID. Wait for the
  // verified document, without inserting anything into the autosave store.
  const asDoc = (budget: Budget) => ({ budgets: { [id]: budget }, order: [id], activeId: id });
  const expected = asDoc({ ...row.document, id });
  const matches = (budget: Budget | undefined) => budget && docsEqual(asDoc({
    ...budget,
    createdAt: row.document.createdAt === undefined ? undefined : budget.createdAt,
    updatedAt: row.document.updatedAt === undefined ? undefined : budget.updatedAt,
  }), expected);
  if (!matches(useBudgetStore.getState().budgets[id])) {
    const wait = timed(signal);
    wait.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const unsubscribe = useBudgetStore.subscribe((state, last) => {
        if (state.budgets[id] !== last.budgets[id] && matches(state.budgets[id])) {
          cleanup();
          resolve();
        }
      });
      const onAbort = () => {
        cleanup();
        reject(wait.reason);
      };
      function cleanup() {
        unsubscribe();
        wait.removeEventListener("abort", onAbort);
      }
      wait.addEventListener("abort", onAbort, { once: true });
    });
  }
  return true;
}
