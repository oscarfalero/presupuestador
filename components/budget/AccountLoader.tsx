"use client";

import dynamic from "next/dynamic";
import { useStrings } from "@/lib/locale";
import { CloudBudgetGate } from "./CloudBudgetGate";
import type { AccountSection } from "./AccountPage";
import styles from "./AccountPage.module.css";

// Same client-only rationale as the budgets list and the editor: the page
// renders persisted company data, so SSR HTML could mismatch the
// hydrated state.
const AccountPage = dynamic(() => import("./AccountPage").then((m) => m.AccountPage), {
  ssr: false,
  loading: () => <LoadingFallback />,
});

function LoadingFallback() {
  const t = useStrings();
  return (
    <div className={styles.page}>
      <p className={`${styles.topbarInner} ${styles.loading}`}>{t["account.loading"]}</p>
    </div>
  );
}

export function AccountLoader({ section }: { section: AccountSection }) {
  return <CloudBudgetGate><AccountPage section={section} /></CloudBudgetGate>;
}
