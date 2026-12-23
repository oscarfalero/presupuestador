"use client";

import { IVA_PRESETS, type Budget } from "@/lib/budget-types";
import { budgetSubtotal, budgetTotalWithIva, chapterSubtotal, isBudgetProvisional, round2 } from "@/lib/calc";
import { useEditorBudget } from "./editor-budget-store";
import { useLocale, useStrings } from "@/lib/locale";
import { fmt } from "@/lib/i18n";
import { formatMoney } from "@/lib/format";
import styles from "./BudgetEditor.module.css";

export function SummaryBlock({ budget, chapters, unpricedCount }: { budget: Budget; chapters: Budget["chapters"]; unpricedCount: number }) {
  const setMeta = useEditorBudget((s) => s.setMeta);
  const t = useStrings();
  const locale = useLocale();
  const subtotal = budgetSubtotal(budget.items);
  const vatAmount = round2(subtotal * (budget.ivaPct / 100));
  const total = budgetTotalWithIva(subtotal, budget.ivaPct, budget.ivaIncluded);
  const provisional = isBudgetProvisional(budget);

  return (
    <section className={styles.card} aria-labelledby="budget-summary-heading">
      <header className={styles.cardHeader}>
        <h2 id="budget-summary-heading">{t["section.summary"]}</h2>
        {provisional ? <span className={styles.provisional}>{t["editor.provisional"]}</span> : null}
      </header>
      <div className={styles.summaryBody}>
        <dl className={styles.summaryRows}>
          {chapters.map((chapter) => (
            <div key={chapter.id} className={styles.summaryChapter}>
              <dt>{chapter.order + 1}. {chapter.title}</dt>
              <dd>{formatMoney(chapterSubtotal(budget.items, chapter.id), locale)}</dd>
            </div>
          ))}
          <div className={styles.summarySubtotal}>
            <dt>{t["meta.subtotal"]}</dt>
            <dd>{formatMoney(subtotal, locale)}</dd>
          </div>
          <div>
            <dt>
              <label>
                {t["meta.vat"]}
                <select
                  value={budget.ivaPending ? "pending" : budget.ivaIncluded ? String(budget.ivaPct) : "excluded"}
                  onChange={(e) =>
                    e.target.value === "excluded"
                      ? setMeta({ ivaIncluded: false })
                      : setMeta({ ivaIncluded: true, ivaPct: Number(e.target.value) })
                  }
                  data-nav-id="meta:vat"
                >
                  {budget.ivaPending ? <option value="pending" disabled>{t["meta.pendingVat"]}</option> : null}
                  <option value="excluded">{t["totals.vatExcludedOption"]}</option>
                  {!budget.ivaPending && budget.ivaIncluded && !IVA_PRESETS.some((rate) => rate === budget.ivaPct)
                    ? <option value={budget.ivaPct}>{budget.ivaPct}%</option> : null}
                  {IVA_PRESETS.map((rate) => <option key={rate} value={rate}>{rate}%</option>)}
                </select>
              </label>
            </dt>
            <dd>
              {budget.ivaPending ? "—" : budget.ivaIncluded ? formatMoney(vatAmount, locale) : <span>{t["totals.vatExcluded"]}</span>}
            </dd>
          </div>
        </dl>
        <dl className={styles.total}>
          <div>
            <dt>{t[provisional ? "meta.provisionalTotal" : "meta.total"]}</dt>
            <dd>{formatMoney(total, locale)}</dd>
          </div>
          {unpricedCount > 0 ? <div className={styles.totalNote}>
            <dt className="sr-only">{t["editor.provisional"]}</dt>
            <dd>{fmt(t[unpricedCount === 1 ? "editor.pendingLine.one" : "editor.pendingLine.other"], { n: unpricedCount })}</dd>
          </div> : null}
        </dl>
      </div>
    </section>
  );
}
