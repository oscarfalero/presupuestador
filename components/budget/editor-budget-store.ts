"use client";

import { createContext, use } from "react";
import { useStore } from "zustand";
import { useBudgetStore, type createDraftBudgetStore } from "@/lib/store";

type EditorStore = ReturnType<typeof createDraftBudgetStore>;

export const EditorBudgetStore = createContext<EditorStore | null>(null);

export function useEditorStore() {
  return use(EditorBudgetStore) ?? useBudgetStore;
}

export function useEditorBudget<T>(select: (state: ReturnType<EditorStore["getState"]>) => T) {
  return useStore(useEditorStore(), select);
}
