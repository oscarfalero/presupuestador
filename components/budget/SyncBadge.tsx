"use client";

import { useSyncStore } from "@/lib/sync-status";
import { useStrings } from "@/lib/locale";
import styles from "./BudgetEditor.module.css";

/** Shows the existing cloud status; local drafts aren't marked as synced. */
export function SyncBadge() {
  const status = useSyncStore((s) => s.status);
  const t = useStrings();
  const label = status === "local" ? null : t[`sync.${status}`];
  return (
    <span role="status" className={styles.syncStatus} data-sync={status}>
      {label ? <><span className={styles.syncDot} aria-hidden="true" />{label}</> : null}
    </span>
  );
}
