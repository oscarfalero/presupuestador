"use client";

import type { ReactNode, Ref } from "react";
import Link from "next/link";
import { useCompanyStore } from "@/lib/company";
import { useStrings } from "@/lib/locale";
import { useSyncStore } from "@/lib/sync-status";
import { AccountMenu } from "./AccountMenu";
import styles from "./BudgetWorkspace.module.css";

const paths = {
  calculator: "M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 2v16h12V4H6Zm2 2h8v4H8V6Zm0 6h2v2H8v-2Zm6 0h2v2h-2v-2Zm-6 4h2v2H8v-2Zm6 0h2v2h-2v-2Z",
  document: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2Zm0-2h12V9h-5V4H6Zm2-3v-2h8v2Zm0-4v-2h8v2Z",
  add: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6Z",
  search: "M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5ZM10 14.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Z",
  copy: "M16 1H4a2 2 0 0 0-2 2v14h2V3h12Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11Z",
  delete: "M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6Zm2-10h8v10H8Zm7-5-1-1h-4L9 4H4v2h16V4Z",
  warning: "M1 21 12 2l11 19Zm3.5-2h15L12 6Zm6.5-2v-2h2v2Zm0-4V9h2v4Z",
};

export function WorkspaceIcon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function BudgetWorkspace({ children, onCreate, createRef, blocked = false }: {
  children: ReactNode;
  onCreate?: () => void;
  createRef?: Ref<HTMLButtonElement>;
  blocked?: boolean;
}) {
  const t = useStrings();
  const company = useCompanyStore((state) => state.profile.name).trim();
  const syncStatus = useSyncStore((state) => state.status);
  const status = blocked && syncStatus !== "error" ? "loading" : syncStatus;
  const statusLabel = status === "local" ? t["budgetList.local"] : t[`sync.${status}`];

  return (
    <div className={styles.workspace}>
      <aside className={styles.sidebar}>
        <div className={styles.sidebarTop}>
          <div className={styles.brand}>
            <span className={styles.brandIcon}><WorkspaceIcon name="calculator" /></span>
            <div>
              <div className={styles.brandName}>Presupuestador</div>
              <div className={styles.sidebarLabel}>{t["budgetList.workspace"]}</div>
            </div>
          </div>
          <nav aria-label={t["budgetList.navigation"]}>
            <Link href="/" aria-current="page" className={styles.navLink}>
              <WorkspaceIcon name="document" /> {t["budgets.title"]}
            </Link>
          </nav>
        </div>
        {!blocked && (
          <div className={styles.sidebarAccount}>
            <AccountMenu workspace />
            <div className={styles.identity}>
              <div className={styles.identityName} title={company || undefined}>{company || t["account.title"]}</div>
              <div className={styles.identityStatus} data-status={status} aria-hidden="true">
                <span className={styles.dot} /> {statusLabel}
              </div>
            </div>
          </div>
        )}
      </aside>
      <div className={styles.content}>
        <header className={styles.header}>
          <div>
            <div className={styles.eyebrow}>{t["budgetList.workspace"]}</div>
            <h1>{t["budgets.title"]}</h1>
          </div>
          <div className={styles.headerActions}>
            <span role="status" className={styles.syncBadge} data-status={status}>
              <span className={styles.dot} aria-hidden="true" /> {statusLabel}
            </span>
            <button ref={createRef} type="button" className={styles.primary} onClick={onCreate} disabled={!onCreate}>
              <WorkspaceIcon name="add" /> {t["budgets.new"]}
            </button>
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}
