"use client";

import { IVA_PRESETS } from "@/lib/budget-types";
import { budgetSubtotal, budgetTotalWithIva, isBudgetProvisional, round2 } from "@/lib/calc";
import { selectActiveBudget, useBudgetStore } from "@/lib/store";
import { useLocale, useStrings } from "@/lib/locale";
import { formatMoney } from "@/lib/format";
import { InlineText } from "./inline-fields";

/**
 * Executive summary card: final price block (subtotal, VAT picker,
 * total) plus the commercial free-text blocks (terms, payment).
 * The header contact/address block no longer carries pricing.
 */
export function SummaryBlock() {
  const { setMeta } = useBudgetStore();
  const budget = useBudgetStore(selectActiveBudget);
  const t = useStrings();
  const locale = useLocale();
  if (!budget) return null;
  const subtotal = budgetSubtotal(budget.items);
  const vatAmount = round2(subtotal * (budget.ivaPct / 100));
  const total = budgetTotalWithIva(subtotal, budget.ivaPct, budget.ivaIncluded);

  return (
    <div className="space-y-4 rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
      <div className="space-y-1 text-sm">
        <div className="flex items-baseline justify-between gap-3">
          <span>{t["meta.subtotal"]}:</span>
          <span className="tabular-nums">{formatMoney(subtotal, locale)}</span>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <label className="flex items-center gap-2">
            {t["meta.vat"]}
            <select
              className="rounded-md border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900 dark:[&>option]:bg-zinc-900 max-md:min-h-11"
              value={budget.ivaPending ? "pending" : budget.ivaIncluded ? String(budget.ivaPct) : "excluded"}
              onChange={(e) =>
                e.target.value === "excluded"
                  ? setMeta({ ivaIncluded: false })
                  : setMeta({ ivaIncluded: true, ivaPct: Number(e.target.value) })
              }
              aria-label={t["meta.vat"]}
              data-nav-id="meta:vat"
            >
              {budget.ivaPending && <option value="pending" disabled>{t["meta.pendingVat"]}</option>}
              <option value="excluded">{t["totals.vatExcludedOption"]}</option>
              {!budget.ivaPending && budget.ivaIncluded && !IVA_PRESETS.some((rate) => rate === budget.ivaPct) && <option value={budget.ivaPct}>{budget.ivaPct}%</option>}
              {IVA_PRESETS.map((v) => (
                <option key={v} value={v}>
                  {v}%
                </option>
              ))}
            </select>
            :
          </label>
          {budget.ivaPending ? null : budget.ivaIncluded ? (
            <span className="tabular-nums">{formatMoney(vatAmount, locale)}</span>
          ) : (
            <span className="text-xs font-normal text-zinc-500 uppercase dark:text-zinc-400">
              {t["totals.vatExcluded"].toUpperCase()}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-3 text-xl font-bold">
          <span>{t[isBudgetProvisional(budget) ? "meta.provisionalTotal" : "meta.total"]}:</span>
          <span className="tabular-nums">{formatMoney(total, locale)}</span>
        </div>
      </div>
      <div>
        <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          {t["section.terms"]}
        </h3>
        <div className="rounded-xl border border-zinc-200 px-4 py-2 text-sm dark:border-zinc-800">
          <InlineText
            value={budget.terms ?? ""}
            onCommit={(terms) => setMeta({ terms })}
            ariaLabel={t["section.terms"]}
            placeholder={t["section.termsPh"]}
            multiline
            navId="meta:terms"
          />
        </div>
      </div>
      <div>
        <h3 className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          {t["section.payment"]}
        </h3>
        <div className="rounded-xl border border-zinc-200 px-4 py-2 text-sm dark:border-zinc-800">
          <InlineText
            value={budget.payment ?? ""}
            onCommit={(payment) => setMeta({ payment })}
            ariaLabel={t["section.payment"]}
            placeholder={t["section.paymentPh"]}
            multiline
            navId="meta:payment"
          />
        </div>
      </div>
    </div>
  );
}
