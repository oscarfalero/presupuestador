"use client";

import dynamic from "next/dynamic";
import { useStrings } from "@/lib/locale";
import { useSyncStore } from "@/lib/sync-status";
import { CloudBudgetGate } from "./CloudBudgetGate";
import { BudgetWorkspace } from "./BudgetWorkspace";
import styles from "./BudgetWorkspace.module.css";

// Same client-only rationale as the editor: the list renders persisted
// budgets, so SSR HTML could mismatch the hydrated state.
const BudgetsPage = dynamic(() => import("./BudgetsPage").then((m) => m.BudgetsPage), {
  ssr: false,
  loading: () => <LoadingFallback />,
});

function LoadingFallback({ gate = false }: { gate?: boolean }) {
  const t = useStrings();
  const failed = useSyncStore((state) => gate && state.status === "error");
  return (
    <BudgetWorkspace blocked>
      <div className={styles.message} aria-busy={!failed}>
        <p role={failed ? "alert" : undefined}>{t[failed ? "sync.loadError" : "budgetList.loading"]}</p>
        {failed && <button className={styles.textButton} type="button" onClick={() => window.location.reload()}>{t["sync.retry"]}</button>}
      </div>
    </BudgetWorkspace>
  );
}

export function BudgetsLoader() {
  return <CloudBudgetGate fallback={<LoadingFallback gate />}><BudgetsPage /></CloudBudgetGate>;
}
