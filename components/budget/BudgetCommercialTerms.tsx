"use client";

import type { Budget } from "@/lib/budget-types";
import { useEditorBudget } from "./editor-budget-store";
import { useStrings } from "@/lib/locale";
import { InlineText } from "./inline-fields";
import styles from "./BudgetEditor.module.css";

export function BudgetCommercialTerms({ budget }: { budget: Budget }) {
  const setMeta = useEditorBudget((s) => s.setMeta);
  const t = useStrings();
  return (
    <section className={styles.card} aria-labelledby="budget-terms-heading">
      <header className={styles.cardHeader}>
        <h2 id="budget-terms-heading">{t["section.terms"]}</h2>
      </header>
      <div className={styles.documentBody}>
        <InlineText
          value={budget.terms ?? ""}
          onCommit={(terms) => setMeta({ terms })}
          ariaLabel={t["section.terms"]}
          placeholder={t["section.termsPh"]}
          multiline
          navId="meta:terms"
          className={styles.documentField}
        />
        <div className={styles.documentSubsection}>
          <h3 id="budget-payment-heading">{t["section.payment"]}</h3>
          <InlineText
            value={budget.payment ?? ""}
            onCommit={(payment) => setMeta({ payment })}
            ariaLabel={t["section.payment"]}
            placeholder={t["section.paymentPh"]}
            multiline
            navId="meta:payment"
            className={styles.documentField}
          />
        </div>
      </div>
    </section>
  );
}
