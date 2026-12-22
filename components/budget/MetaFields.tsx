"use client";

import { useBudgetStore } from "@/lib/store";
import type { Budget } from "@/lib/budget-types";
import { useStrings } from "@/lib/locale";
import { IntroSection } from "./IntroSection";
import styles from "./BudgetEditor.module.css";

/** Editable client-facing document information. */
export function MetaFields({ budget }: { budget: Budget }) {
  const setMeta = useBudgetStore((s) => s.setMeta);
  const t = useStrings();

  return (
    <section className={styles.card} aria-labelledby="budget-details-heading">
      <header className={styles.cardHeader}>
        <h2 id="budget-details-heading">{t["editor.details"]}</h2>
        <span>{t["editor.document"]}</span>
      </header>
      <div className={styles.metaBody}>
        <div className={styles.metaFields}>
          <label>
            <span>{t["meta.number"]}</span>
            <input value={budget.number} onChange={(e) => setMeta({ number: e.target.value })} data-nav-id="meta:number" />
          </label>
          <label>
            <span>{t["meta.date"]}</span>
            <input type="date" value={budget.date} onChange={(e) => setMeta({ date: e.target.value })} data-nav-id="meta:date" />
          </label>
          <label>
            <span>{t["meta.client"]}</span>
            <input value={budget.clientName} onChange={(e) => setMeta({ clientName: e.target.value })} placeholder={t["meta.clientPlaceholder"]} data-nav-id="meta:client" />
          </label>
          <label className={styles.addressField}>
            <span>{t["meta.address"]}</span>
            <input value={budget.address} onChange={(e) => setMeta({ address: e.target.value })} placeholder={t["meta.address"]} data-nav-id="meta:address" />
          </label>
        </div>
        <IntroSection intro={budget.intro ?? ""} />
      </div>
    </section>
  );
}
