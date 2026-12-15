import { create } from "zustand";

export type SyncStatus = "local" | "loading" | "saving" | "synced" | "error";

export interface BudgetScope { userId: string; accountId: string }

interface SyncState {
  status: SyncStatus;
  budgetReady: boolean;
  budgetScope: BudgetScope | null;
  setBudgetScope: (scope: BudgetScope | null) => void;
  setStatus: (status: SyncStatus) => void;
  setBudgetReady: (ready: boolean) => void;
}

/** Ephemeral cloud-sync indicator. Never persisted. */
export const useSyncStore = create<SyncState>()((set) => ({
  status: "local",
  budgetReady: false,
  budgetScope: null,
  setBudgetScope: (budgetScope) => set({ budgetScope }),
  setStatus: (status) => set({ status }),
  setBudgetReady: (budgetReady) => set({ budgetReady }),
}));
