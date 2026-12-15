import { create } from "zustand";

export type SyncStatus = "local" | "loading" | "saving" | "synced" | "error";

interface SyncState {
  status: SyncStatus;
  budgetReady: boolean;
  setStatus: (status: SyncStatus) => void;
  setBudgetReady: (ready: boolean) => void;
}

/** Ephemeral cloud-sync indicator. Never persisted. */
export const useSyncStore = create<SyncState>()((set) => ({
  status: "local",
  budgetReady: false,
  setStatus: (status) => set({ status }),
  setBudgetReady: (budgetReady) => set({ budgetReady }),
}));
