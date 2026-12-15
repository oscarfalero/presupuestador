"use client";

import Link from "next/link";
import { formatMoney } from "@/lib/format";
import { useLocale } from "@/lib/locale";
import { proposalCopy, type ProposalCopy } from "@/lib/proposal-copy";
import { reviewFields, type ProposalDetail } from "@/lib/proposal-review";

const statusNote = { pending: "pendingNote", applied: "saved", discarded: "discardedNote", conflict: "conflictNote", expired: "expiredNote" } as const;
const fields: Record<string, keyof ProposalCopy> = {
  number: "number", name: "name", clientName: "clientName", address: "address", date: "date", ivaPct: "ivaPct",
  ivaIncluded: "ivaIncluded", intro: "introField", terms: "terms", payment: "payment", title: "rowTitle",
  description: "description", code: "code", um: "um", quantity: "quantity", price: "price",
};

export function ProposalReview({ proposal, busy, error, onAction }: {
  proposal: ProposalDetail;
  busy: boolean;
  error: string | null;
  onAction: (action: "confirm" | "discard") => void;
}) {
  const locale = useLocale();
  const t = proposalCopy[locale];
  const { totals, warnings, changes } = proposal.review;
  const rows = reviewFields(changes);
  const hasWarnings = warnings.length > 0;
  const title = proposal.title ?? t.untitled;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const value = (field: string, input: unknown) => {
    if (input === null || input === undefined || input === "") return <span className="text-zinc-500 dark:text-zinc-400">{t.none}</span>;
    if (typeof input === "boolean") return input ? t.yes : t.no;
    if (typeof input === "number") return field === "price" ? formatMoney(input, locale) : new Intl.NumberFormat(locale).format(input);
    return typeof input === "string" ? input : t.none;
  };
  const money = (input: number | undefined) => input === undefined ? t.none : formatMoney(input, locale);
  return (
    <>
      <header className="mt-5 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <h1 className="text-3xl font-semibold tracking-tight">{t.review}</h1>
        <p className="mt-1 break-words text-lg">{title}</p>
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
          <div className="flex gap-2"><dt className="sr-only">{t.target}</dt><dd>{proposal.baseVersion === null ? t.newType : `${t.withVersion} ${proposal.baseVersion}`}</dd></div>
          {proposal.status === "pending" && <div className="flex gap-2"><dt>{t.expiresAt}</dt><dd><time dateTime={proposal.expiresAt}>{date.format(new Date(proposal.expiresAt))}</time></dd></div>}
        </dl>
      </header>
      <p className="mt-4 text-sm" role="status">{t[proposal.status]}. {t[statusNote[proposal.status]]}</p>
      <section className="mt-6 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 sm:p-5" aria-labelledby="proposal-impact">
        <h2 id="proposal-impact" className="text-lg font-semibold">{t.impact}</h2>
        <table className="mt-2 w-full table-fixed text-sm tabular-nums">
          <thead className="text-zinc-600 dark:text-zinc-400">
            <tr><td className="w-1/4" /><th scope="col" className="p-1 text-right font-medium">{t.official}</th><th scope="col" className="p-1 text-right font-medium">{t.proposed}</th><th scope="col" className="p-1 text-right font-medium">{t.difference}</th></tr>
          </thead>
          <tbody>
            <tr className="border-b border-zinc-200 dark:border-zinc-800"><th scope="row" className="py-2 text-left font-medium">{t.subtotal}</th><td className="break-words p-1 text-right">{money(totals.before?.subtotal)}</td><td className="break-words p-1 text-right">{money(totals.after.subtotal)}</td><td className="break-words p-1 text-right">{money(Math.round((totals.after.subtotal - (totals.before?.subtotal ?? 0)) * 100) / 100)}</td></tr>
            <tr className="font-semibold"><th scope="row" className="py-2 text-left">{t.total}</th><td className="break-words p-1 text-right">{money(totals.before?.total)}</td><td className="break-words p-1 text-right">{money(totals.after.total)}</td><td className="break-words p-1 text-right">{money(totals.totalDelta)}</td></tr>
          </tbody>
        </table>
        {hasWarnings && (
          <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100" id="proposal-warnings">
            <p>{t.provisional}</p>
            <ul className="mt-1 list-disc pl-5">{warnings.map(({ code, itemId, itemLabel }) => <li className="break-words" key={`${code}:${itemId ?? ""}`}>{t[code]}{itemId && `: ${itemLabel || itemId}`}</li>)}</ul>
          </div>
        )}
      </section>
      <section className="mt-7" aria-labelledby="proposal-changes">
        <h2 id="proposal-changes" className="text-lg font-semibold">{t.changes}</h2>
        <table className="mt-2 w-full table-fixed border-collapse text-sm">
          <thead className="border-b border-zinc-300 text-left text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
            <tr><th scope="col" className="w-[28%] py-2 pr-2 font-medium">{t.field}</th><th scope="col" className="p-2 font-medium">{t.official}</th><th scope="col" className="p-2 font-medium">{t.proposed}</th></tr>
          </thead>
          <tbody>{rows.map((row) => (
            <tr key={`${row.entity}:${row.id}:${row.field}`} className="border-b border-zinc-200 align-top dark:border-zinc-800">
              <th scope="row" className="break-words py-3 pr-2 text-left font-medium">
                {t[fields[row.field] ?? "field"]}
                {row.entity !== "budget" && <span className="mt-1 block text-xs font-normal text-zinc-600 dark:text-zinc-400">{row.label || (row.entity === "item" ? t.item : t.chapter)}</span>}
              </th>
              <td className="whitespace-pre-wrap break-words p-2 py-3">{value(row.field, row.before)}</td>
              <td className="whitespace-pre-wrap break-words bg-zinc-50 p-2 py-3 dark:bg-zinc-900/70">{value(row.field, row.after)}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>
      <footer className="mt-5 space-y-3" aria-busy={busy}>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {proposal.status === "pending" && (
          <div className="flex flex-wrap gap-3">
            <button type="button" className="min-h-11 rounded-full bg-zinc-900 px-4 font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-white dark:text-zinc-900" disabled={busy || hasWarnings} aria-describedby={hasWarnings ? "proposal-warnings" : undefined} onClick={() => onAction("confirm")}>{busy ? t.saving : t.apply}</button>
            <button type="button" className="min-h-11 rounded-full border border-zinc-300 px-4 font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800" disabled={busy} onClick={() => onAction("discard")}>{t.discard}</button>
          </div>
        )}
        {(proposal.status === "applied" || (proposal.status === "conflict" && proposal.baseVersion !== null)) && <Link className="inline-flex min-h-11 items-center underline" href={`/budgets/${encodeURIComponent(proposal.budgetId)}`}>{t.openBudget}</Link>}
      </footer>
    </>
  );
}