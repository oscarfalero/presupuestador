"use client";

import dynamic from "next/dynamic";
import { useStrings } from "@/lib/locale";
import { CloudBudgetGate } from "./CloudBudgetGate";
import styles from "./BudgetEditor.module.css";

// The editor is fully interactive and client-state driven (zustand +
// dnd-kit generate IDs at runtime), so it must not be server-rendered:
// SSR HTML would carry different IDs than the client hydration pass,
// causing hydration mismatches (dnd-kit `DndDescribedBy-*` attributes).
export const BudgetEditorCanvas = dynamic(
  () => import("./BudgetEditor").then((m) => m.BudgetEditor),
  {
    ssr: false,
    loading: () => <LoadingFallback />,
  },
);

function LoadingFallback() {
  const t = useStrings();
  return (
    <div className={styles.feedback} role="status">
      <p>{t["loading.editor"]}</p>
    </div>
  );
}

export function BudgetEditorLoader({ budgetId }: { budgetId: string }) {
  return <CloudBudgetGate><BudgetEditorCanvas budgetId={budgetId} /></CloudBudgetGate>;
}
