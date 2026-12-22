"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useBudgetStore, sortBudgetIds } from "@/lib/store";
import { budgetListEntry, filterBudgetList, summarizeBudgetList, type BudgetListFilter } from "@/lib/budget-list";
import { useLocale, useStrings } from "@/lib/locale";
import { formatDate, formatMoney } from "@/lib/format";
import { ConfirmButton } from "./ConfirmButton";
import { BudgetWorkspace, WorkspaceIcon } from "./BudgetWorkspace";
import styles from "./BudgetWorkspace.module.css";

const pricingCopy = {
  es: { complete: "Importes definitivos", warning: "Importes provisionales", review: "Importes por revisar", filter: "Filtrar por estado del importe" },
  en: { complete: "Pricing complete", warning: "Provisional pricing", review: "Pricing to review", filter: "Filter by pricing status" },
};

function Warning({ children }: { children: string }) {
  return <span className={styles.warning}><WorkspaceIcon name="warning" size={14} />{children}</span>;
}

/** Budgets index: filter, create, open, duplicate and delete persisted budgets. */
export function BudgetsPage() {
  const budgets = useBudgetStore((state) => state.budgets);
  const order = useBudgetStore((state) => state.order);
  const newBudget = useBudgetStore((state) => state.newBudget);
  const duplicateBudget = useBudgetStore((state) => state.duplicateBudget);
  const removeBudget = useBudgetStore((state) => state.removeBudget);
  const t = useStrings();
  const locale = useLocale();
  const pricing = pricingCopy[locale];
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const rowLinks = useRef(new Map<string, HTMLAnchorElement>());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<BudgetListFilter>("all");
  const rows = useMemo(() => sortBudgetIds(order, budgets).flatMap((id) => (
    budgets[id] ? [budgetListEntry(budgets[id])] : []
  )), [order, budgets]);
  const summary = useMemo(() => summarizeBudgetList(rows), [rows]);
  const results = filterBudgetList(rows, filter, query);
  const counts = { all: summary.count, complete: summary.complete, warning: summary.review };
  const money = (amount: number) => formatMoney(amount, locale).replace("€", "\u00a0€");
  const create = () => router.push(`/budgets/${newBudget(t["budgets.newName"])}`);

  return (
    <BudgetWorkspace onCreate={create} createRef={createButton}>
      <section aria-label={t["budgetList.summary"]}>
        <dl className={styles.metrics}>
          <div>
            <dt>{t["budgetList.count"]}</dt>
            <dd>{summary.count}</dd>
          </div>
          <div>
            <dt>{t["budgetList.total"]}</dt>
            <dd>{money(summary.accumulated)} {summary.review > 0 && <span className={styles.metricNote}>{t["budgetList.includesProvisional"]}</span>}</dd>
          </div>
          <div>
            <dt>{pricing.review}</dt>
            <dd>{summary.review} {summary.review > 0 && <Warning>{t["budgetList.provisional"]}</Warning>}</dd>
          </div>
        </dl>
      </section>

      {summary.count > 0 && (
        <section className={styles.toolbar} aria-label={t["budgetList.searchGroup"]}>
          <label className={styles.search}>
            <span className="sr-only">{t["budgetList.search"]}</span>
            <WorkspaceIcon name="search" />
            <input ref={search} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t["budgetList.placeholder"]} />
          </label>
          <div className={styles.filters} role="group" aria-label={pricing.filter}>
            {(["all", "complete", "warning"] as const).map((key) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {key === "all" ? t["budgetList.all"] : pricing[key]} ({counts[key]})
              </button>
            ))}
          </div>
          <p role="status" className="sr-only">{t["budgetList.results"].replace("{count}", String(results.length))}</p>
        </section>
      )}

      <p role="status" className="sr-only">{copiedId && budgets[copiedId] ? `${t["budgetList.duplicated"]} ${budgets[copiedId].number}` : ""}</p>
      {copiedId && budgets[copiedId] && (
        <p className={styles.copyNotice}>{t["budgetList.duplicated"]} <Link href={`/budgets/${copiedId}`}>{t["budgetList.openCopy"]}</Link></p>
      )}

      {summary.count === 0 ? (
        <div className={styles.message}>
          <h2>{t["budgets.emptyTitle"]}</h2>
          <p>{t["budgets.emptyBody"]}</p>
          <button type="button" className={styles.primary} onClick={create}><WorkspaceIcon name="add" />{t["budgets.new"]}</button>
        </div>
      ) : results.length === 0 ? (
        <div className={styles.message}>
          <h2>{t["budgetList.noResults"]}</h2>
          <button type="button" className={styles.textButton} onClick={() => { setQuery(""); setFilter("all"); search.current?.focus(); }}>
            {t["budgetList.reset"]}
          </button>
        </div>
      ) : (
        <table className={styles.ledger} role="table" aria-label={t["budgetList.list"]}>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">{t["budgetList.code"]}</th>
              <th role="columnheader" scope="col">{t["budgetList.project"]}</th>
              <th role="columnheader" scope="col">{t["budgetList.date"]}</th>
              <th role="columnheader" scope="col">{t["budgetList.amount"]}</th>
              <th role="columnheader" scope="col">{t["budgetList.actions"]}</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {results.map(({ budget, total, provisional, empty, unpriced, missingQuantity, pendingVat }, index) => {
              const { id, number, name, clientName, date } = budget;
              const title = name.trim() || t["budgets.newName"];
              const identity = number.trim() ? `${number} · ${title}` : title;
              const warning = missingQuantity ? "incomplete" : "unpriced";
              const itemWarning = unpriced === 1 ? t[`budgetList.${warning}One`] : t[`budgetList.${warning}Many`].replace("{count}", String(unpriced));
              return (
                <tr role="row" key={id}>
                  <td role="cell"><span className={styles.code}>{number.trim() || "—"}</span></td>
                  <th role="rowheader" scope="row" className={styles.project}>
                    <div className={styles.projectTitle}>
                      <Link href={`/budgets/${id}`} prefetch={false} ref={(link) => {
                        if (link) rowLinks.current.set(id, link);
                        else rowLinks.current.delete(id);
                      }}>{title}</Link>
                      {empty && <Warning>{t["budgetList.noItems"]}</Warning>}
                      {unpriced > 0 && <Warning>{itemWarning}</Warning>}
                      {pendingVat && <Warning>{t["budgetList.pendingVat"]}</Warning>}
                    </div>
                    {clientName.trim() && <div className={styles.client}>{t["budgetList.client"]}: {clientName}</div>}
                  </th>
                  <td role="cell" className={styles.date}>{date.trim() ? formatDate(date, locale) : "—"}</td>
                  <td role="cell" className={styles.amount}>
                    {money(total)}
                    {provisional && <div className={styles.provisional}>{t["budgetList.provisional"]}</div>}
                  </td>
                  <td role="cell" className={styles.rowActions}>
                    <button type="button" className={styles.iconButton} onClick={() => setCopiedId(duplicateBudget(id, t["budgets.copySuffix"]))} title={t["budgets.duplicate"]} aria-label={`${t["budgets.duplicate"]}: ${identity}`}>
                      <WorkspaceIcon name="copy" />
                    </button>
                    <ConfirmButton
                      label={<WorkspaceIcon name="delete" />}
                      confirmLabel={t["budgetList.confirmDelete"]}
                      title={t["budgets.delete"]}
                      ariaLabel={`${t["budgets.delete"]}: ${identity}`}
                      confirmAriaLabel={`${t["budgetList.confirmDelete"]}: ${identity}`}
                      onConfirm={() => {
                        // The row and its focused confirmation button are about to disappear.
                        const neighbor = results[index + 1] ?? results[index - 1];
                        const fallback = summary.count === 1 ? createButton.current : search.current;
                        (neighbor ? rowLinks.current.get(neighbor.budget.id) ?? fallback : fallback)?.focus();
                        removeBudget(id);
                      }}
                      className={`${styles.iconButton} ${styles.delete}`}
                      confirmClassName={styles.confirm}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </BudgetWorkspace>
  );
}
