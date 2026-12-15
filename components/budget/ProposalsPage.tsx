"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "@/lib/locale";
import { proposalCopy } from "@/lib/proposal-copy";
import type { ProposalDetail, ProposalSummary } from "@/lib/proposal-review";
import { useBudgetStore } from "@/lib/store";
import { useSyncStore, type BudgetScope } from "@/lib/sync-status";
import { fetchBudgetPage } from "@/lib/versioned-sync";
import { CloudBudgetGate } from "./CloudBudgetGate";
import { ProposalReview } from "./ProposalReview";

const inputStyle = "min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900";
const buttonStyle = "min-h-11 rounded-full bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-white dark:text-zinc-900";
const linkStyle = "inline-flex min-h-11 items-center text-sm underline underline-offset-4";

type ReviewResponse = Partial<Omit<ProposalDetail, "status">> & { status: string; proposals?: ProposalSummary[] };
async function proposalRequest(scope: BudgetScope, query = "", body?: unknown, signal?: AbortSignal): Promise<ReviewResponse> {
  const deadline = AbortSignal.timeout(15_000);
  const response = await fetch(`/api/budget-proposals${query}`, {
    cache: "no-store", method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json", "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  return response.json() as Promise<ReviewResponse>;
}

export function ProposalsPage({ proposalId }: { proposalId?: string }) {
  const scope = useSyncStore((state) => state.budgetScope);
  const t = proposalCopy[useLocale()];
  return (
    <CloudBudgetGate>
      <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-10">
        <Link className={linkStyle} href={proposalId ? "/proposals" : "/"}>{proposalId ? t.backToProposals : t.back}</Link>
        {scope ? <ProposalScreen key={`${scope.userId}:${scope.accountId}:${proposalId ?? "list"}`} scope={scope} proposalId={proposalId} /> : (
          <><h1 className="mt-3 text-3xl font-semibold tracking-tight">{t.title}</h1><p className="mt-2 text-sm" role="status">{t.unavailable}</p></>
        )}
      </main>
    </CloudBudgetGate>
  );
}

function ProposalScreen({ scope, proposalId }: { scope: BudgetScope; proposalId?: string }) {
  const locale = useLocale();
  const t = proposalCopy[locale];
  const [response, setResponse] = useState<ReviewResponse | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const query = proposalId ? `?${new URLSearchParams({ id: proposalId })}` : "";

  useEffect(() => {
    const controller = new AbortController();
    void proposalRequest(scope, query, undefined, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResponse(data);
    }, () => { if (!controller.signal.aborted) setResponse({ status: "unavailable" }); });
    return () => controller.abort();
  }, [scope, query, retry]);

  async function onAction(action: "confirm" | "discard") {
    if (!proposalId || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await proposalRequest(scope, "", { action, proposalId });
      if (["applied", "discarded", "conflict", "expired"].includes(next.status)) {
        setResponse((current) => current && ({ ...current, status: next.status, version: next.version ?? current.version }));
      } else setError(next.status === "incomplete" ? t.provisional : t.actionError);
    } catch { setError(t.actionError); }
    finally { locked.current = false; setBusy(false); }
  }

  const reload = () => { setResponse(null); setRetry((i) => i + 1); };
  if (!response) return <p className="mt-3" role="status">{t.loading}</p>;
  if (proposalId && response.review && response.budgetId && response.expiresAt) {
    return <ProposalReview proposal={response as ProposalDetail} busy={busy} error={error} onAction={(action) => void onAction(action)} />;
  }
  if (response.status !== "ok" || !response.proposals) {
    const missing = response.status === "not_found" || response.status === "invalid";
    return <div className="mt-3 space-y-3"><h1 className="text-3xl font-semibold">{proposalId ? t.review : t.title}</h1><p role="status">{missing ? t.missing : response.status === "forbidden" ? t.unavailable : t.loadError}</p>
      {!missing && response.status !== "forbidden" && <button className={linkStyle} type="button" onClick={reload}>{t.retry}</button>}</div>;
  }
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  return (
    <>
      <header className="mt-3"><h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1><p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t.intro}</p></header>
      <PrepareProposal scope={scope} />
      <section className="mt-8" aria-labelledby="recent-proposals">
        <h2 id="recent-proposals" className="text-lg font-semibold">{t.recent}</h2>
        {response.proposals.length === 0 ? <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{t.empty}</p> : (
          <ul className="mt-2 divide-y divide-zinc-200 border-y border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {response.proposals.map((proposal) => <li key={proposal.proposalId}>
              <Link href={`/proposals/${proposal.proposalId}`} className="flex min-h-14 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-2 py-3 hover:bg-zinc-50 focus-visible:outline-offset-[-2px] dark:hover:bg-zinc-900">
                <span className="min-w-0 break-words font-medium">{proposal.title ?? t.untitled}</span>
                <span className="text-sm text-zinc-600 dark:text-zinc-400">{t[proposal.status]} · <time dateTime={proposal.createdAt}>{date.format(new Date(proposal.createdAt))}</time></span>
              </Link>
            </li>)}
          </ul>
        )}
      </section>
    </>
  );
}

function PrepareProposal({ scope }: { scope: BudgetScope }) {
  const router = useRouter();
  const t = proposalCopy[useLocale()];
  const budgets = useBudgetStore((state) => state.budgets);
  const order = useBudgetStore((state) => state.order);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const vat = String(form.get("vat") ?? "");
    if (!name) { setError(t.invalid); return; }
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      const fields = target ? { name } : { name, ivaPct: vat ? Number(vat) : null };
      const operations = [{ op: "set_details", fields }];
      let proposal;
      if (target) {
        const source = await fetchBudgetPage(new URLSearchParams({ id: target }), AbortSignal.timeout(15_000));
        if (source.mode !== "versioned" || source.userId !== scope.userId || source.accountId !== scope.accountId || source.rows[0]?.id !== target) {
          setError(t.conflictNote); return;
        }
        proposal = { kind: "update", budgetId: target, baseVersion: source.rows[0].version, operations };
      } else proposal = { kind: "create", operations };
      const result = await proposalRequest(scope, "", { action: "stage", proposal });
      if (result.status === "pending" && result.proposalId) router.push(`/proposals/${result.proposalId}`);
      else setError(result.status === "conflict" || result.status === "not_found" ? t.conflictNote : result.status === "invalid" ? t.invalid : t.actionError);
    } catch { setError(t.actionError); }
    finally { locked.current = false; setBusy(false); }
  }

  return (
    <details className="mt-6 rounded-xl border border-zinc-200 dark:border-zinc-800">
      <summary className="min-h-11 cursor-pointer px-4 py-3 font-medium">{t.draft}</summary>
      <form className="space-y-4 border-t border-zinc-200 p-4 dark:border-zinc-800" onSubmit={(event) => void prepare(event)} aria-busy={busy}>
        <fieldset className="space-y-4 disabled:opacity-70" disabled={busy}>
          <label className="block space-y-1 text-sm font-medium"><span>{t.target}</span>
            <select className={inputStyle} value={target} onChange={(event) => setTarget(event.target.value)}>
              <option value="">{t.newBudget}</option>
              {order.map((id) => Object.hasOwn(budgets, id) && <option key={id} value={id}>{[budgets[id].number, budgets[id].name].filter(Boolean).join(" · ")}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium"><span>{t.name}</span>
            <input className={inputStyle} name="name" required pattern=".*\S.*" maxLength={2000} />
          </label>
          {!target && <div><label className="block space-y-1 text-sm font-medium"><span>{t.vat}</span>
            <input className={inputStyle} name="vat" type="number" min="0" max="100" step="0.01" inputMode="decimal" aria-describedby="draft-vat-hint" />
          </label><p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400" id="draft-vat-hint">{t.vatHint}</p></div>}
          <button type="submit" className={buttonStyle}>{busy ? t.preparing : t.prepare}</button>
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      </form>
    </details>
  );
}