"use client";

import type { Budget } from "@/lib/budget-types";
import { useBudgetStore } from "@/lib/store";
import { useStrings } from "@/lib/locale";
import { InlineText } from "./inline-fields";
import styles from "./BudgetEditor.module.css";

export function BudgetCommercialTerms({ budget }: { budget: Budget }) {
  const setMeta = useBudgetStore((s) => s.setMeta);
  const t = useStrings();
  return (
    <div className={`${styles.twoColumns} ${styles.commercial}`}>
      {(["terms", "payment"] as const).map((field) => (
        <section key={field} className={styles.card} aria-labelledby={`budget-${field}-heading`}>
          <header className={styles.cardHeader}>
            <h2 id={`budget-${field}-heading`}>{t[`section.${field}`]}</h2>
          </header>
          <div className={styles.commercialBody}>
            <InlineText
              value={budget[field] ?? ""}
              onCommit={(value) => setMeta({ [field]: value })}
              ariaLabel={t[`section.${field}`]}
              placeholder={t[`section.${field}Ph`]}
              multiline
              navId={`meta:${field}`}
              className={styles.commercialField}
            />
          </div>
        </section>
      ))}
    </div>
  );
}
