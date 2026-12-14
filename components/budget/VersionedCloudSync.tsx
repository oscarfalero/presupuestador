"use client";

import { useEffect, useRef, useState } from "react";
import { uid, type Budget } from "@/lib/budget-types";
import { profilesEqual, readMarker, supabaseCompanyIo, writeMarker } from "@/lib/cloud";
import { emptyCompany, useCompanyStore } from "@/lib/company";
import { useStrings } from "@/lib/locale";
import { mergePersistedState, useBudgetStore } from "@/lib/store";
import { getBrowserClient } from "@/lib/supabase";
import { useSyncStore } from "@/lib/sync-status";
import {
  acknowledgeBudget, fetchBudgetPage, nextBudgetMutation, orderVersionedRows, stageBudget,
  type BudgetBootPage, type PendingBudget, type VersionedRow,
} from "@/lib/versioned-sync";

type Initial = Extract<BudgetBootPage, { mode: "versioned" }>;
type Notice = { blocked: { id: string; name: string; canCopy: boolean; reason: "conflict" | "invalid" }[]; error: boolean; storageError: boolean };

function loadPending(storageKey: string): Map<string, PendingBudget> {
  const raw = sessionStorage.getItem(storageKey);
  return raw ? new Map(JSON.parse(raw) as [string, PendingBudget][]) : new Map();
}

export function VersionedCloudSync({ initial, isCurrent }: { initial: Initial; isCurrent: () => boolean }) {
  const t = useStrings();
  const [notice, setNotice] = useState<Notice>({ blocked: [], error: false, storageError: false });
  const actions = useRef<{ retry: () => void; recover: (id: string, copy: boolean, suffix: string) => void; download: () => void }>(null);

  useEffect(() => {
    const client = getBrowserClient();
    if (!client) return;
    const scope = `presupuestador-pending-v1:${initial.userId}:${initial.accountId}`;
    const companyIo = supabaseCompanyIo(client);
    const { setStatus, setBudgetReady } = useSyncStore.getState();
    const versions = new Map<string, number>();
    let pending = new Map<string, PendingBudget>();
    let cancelled = false;
    let running = false;
    let applying = false;
    let networkError = false;
    let storageError = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let companyBaseline = emptyCompany();
    const unsubs: (() => void)[] = [];
    const alive = () => !cancelled && isCurrent();

    function updateNotice() {
      if (!alive()) return;
      const blocked: Notice["blocked"] = [];
      for (const [id, entry] of pending) {
        if (entry.blocked) blocked.push({ id, name: entry.draft?.name || id, canCopy: !!entry.draft, reason: entry.blocked });
      }
      setNotice({ blocked, error: networkError, storageError });
    }

    function persist() {
      try {
        if (pending.size) sessionStorage.setItem(scope, JSON.stringify([...pending]));
        else sessionStorage.removeItem(scope);
        storageError = false;
      } catch { storageError = true; }
      updateNotice();
    }

    function assertScope(page: BudgetBootPage): asserts page is Initial {
      if (page.mode !== "versioned" || page.userId !== initial.userId || page.accountId !== initial.accountId) {
        throw new Error("Budget session changed");
      }
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => { void flush(); }, 600);
    }

    async function flush() {
      if (running || !alive() || !useSyncStore.getState().budgetReady) return;
      running = true;
      networkError = false;
      try {
        for (const id of [...pending.keys()]) {
          const entry = pending.get(id);
          if (!entry || !alive()) continue;
          const mutation = nextBudgetMutation(id, entry, uid);
          if (!mutation) continue;
          pending.set(id, { ...entry, sent: mutation });
          persist(); // preserve the operation UUID and exact payload until acknowledgement
          setStatus("saving");
          const response = await fetch("/api/budget-sync", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Budget-User": initial.userId, "X-Budget-Account": initial.accountId },
            body: JSON.stringify(mutation),
          });
          if (!alive()) return;
          const result = await response.json() as { status: string; version?: number };
          if (!alive()) return;
          const latest = pending.get(id)!;
          if (response.ok && result.status === "applied" && Number.isSafeInteger(result.version)) {
            const version = result.version!;
            if (mutation.action === "delete") versions.delete(id);
            else versions.set(id, version);
            const remainder = acknowledgeBudget(latest, mutation, version);
            if (remainder) pending.set(id, remainder);
            else pending.delete(id);
          } else if (["conflict", "not_found", "idempotency_conflict"].includes(result.status)) {
            pending.set(id, { ...latest, blocked: "conflict" });
          } else if (result.status === "invalid") {
            // Edits made while a rejected payload was in flight get their own attempt.
            pending.set(id, mutation.action !== "delete" && latest.draft !== entry.draft
              ? { baseVersion: latest.baseVersion, draft: latest.draft }
              : { ...latest, blocked: "invalid" });
          } else throw new Error("Budget write unavailable");
          persist();
        }
        if (!alive()) return;
        const profile = useCompanyStore.getState().profile;
        if (!profilesEqual(companyBaseline, profile)) {
          setStatus("saving");
          await companyIo.save(initial.userId, profile);
          companyBaseline = profile;
        }
      } catch {
        networkError = true;
      } finally {
        running = false;
        if (alive()) {
          const hasWork = [...pending.values()].some((entry) => !entry.blocked) ||
            !profilesEqual(companyBaseline, useCompanyStore.getState().profile);
          setStatus(networkError || [...pending.values()].some((entry) => entry.blocked) ? "error" : hasWork ? "saving" : "synced");
          updateNotice();
          if (!networkError && hasWork) schedule();
        }
      }
    }

    async function recover(id: string, copy: boolean, suffix: string) {
      const entry = pending.get(id);
      if (!entry?.blocked) return;
      try {
        const page = await fetchBudgetPage(new URLSearchParams({ id }));
        assertScope(page);
        if (!alive() || pending.get(id) !== entry) return;
        if (copy && entry.draft) useBudgetStore.getState().duplicateBudget(id, suffix);
        const current = useBudgetStore.getState();
        const row = page.rows[0];
        const budgets = { ...current.budgets };
        const order = current.order.filter((key) => key !== id);
        if (row) {
          Object.defineProperty(budgets, id, { value: { ...row.document, id }, enumerable: true, configurable: true, writable: true });
          order.push(id);
          versions.set(id, row.version);
        } else {
          delete budgets[id];
          versions.delete(id);
        }
        pending.delete(id);
        applying = true;
        try {
          // Rehydrate legacy documents the same way as on first load.
          useBudgetStore.setState(mergePersistedState({ budgets, order, activeId: current.activeId }, current));
        } finally { applying = false; }
        persist();
        schedule();
      } catch {
        networkError = true;
        updateNotice();
      }
    }

    function download() {
      if (!alive() || !pending.size) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify([...pending], null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "budget-drafts-private.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }

    async function boot() {
      const profilePromise = companyIo.load(initial.userId).then((value) => ({ value }), () => ({ value: null, failed: true }));
      const rows: VersionedRow[] = [...initial.rows];
      let cursor = initial.after;
      while (cursor && alive()) {
        const page = await fetchBudgetPage(new URLSearchParams({ after: cursor }));
        assertScope(page);
        if (page.after === cursor) throw new Error("Duplicate budget cursor");
        rows.push(...page.rows);
        cursor = page.after;
      }
      const profile = await profilePromise;
      if (!alive()) return;
      if ("failed" in profile) throw new Error("Company profile unavailable");
      try { pending = loadPending(scope); } catch { storageError = true; }
      const ordered = orderVersionedRows(rows);
      const documents = new Map<string, Budget>();
      for (const row of ordered) {
        versions.set(row.id, row.version);
        documents.set(row.id, { ...row.document, id: row.id });
      }
      for (const [id, entry] of pending) {
        if (entry.draft) documents.set(id, entry.draft);
        else documents.delete(id);
      }
      const current = useBudgetStore.getState();
      const activeId = readMarker() === initial.userId ? current.activeId : null;
      useBudgetStore.setState({ ...mergePersistedState({ budgets: Object.fromEntries(documents), order: [...documents.keys()], activeId }, current), lastDeleted: null });
      companyBaseline = profile.value ?? emptyCompany();
      useCompanyStore.setState({ profile: companyBaseline });
      writeMarker(initial.userId);
      unsubs.push(useBudgetStore.subscribe((state, last) => {
        if (!alive() || applying || state.budgets === last.budgets) return;
        let changed = false;
        for (const id of new Set([...Object.keys(state.budgets), ...Object.keys(last.budgets)])) {
          const draft = Object.hasOwn(state.budgets, id) ? state.budgets[id] : null;
          const previous = Object.hasOwn(last.budgets, id) ? last.budgets[id] : null;
          if (draft === previous) continue;
          changed = true;
          const entry = stageBudget(pending.get(id), versions.get(id) ?? null, draft);
          if (entry) pending.set(id, entry);
          else pending.delete(id);
        }
        if (changed) { persist(); schedule(); }
      }), useCompanyStore.subscribe(schedule));
      actions.current = { retry: () => { void flush(); }, recover: (id, copy, suffix) => { void recover(id, copy, suffix); }, download };
      window.addEventListener("online", schedule);
      setBudgetReady(true);
      if (pending.size) { updateNotice(); schedule(); }
      else setStatus("synced");
      if (storageError) updateNotice();
    }

    void boot().catch(() => { if (alive()) setStatus("error"); });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsubs.forEach((unsub) => unsub());
      window.removeEventListener("online", schedule);
      actions.current = null;
    };
  }, [initial, isCurrent]);

  if (!notice.blocked.length && !notice.error && !notice.storageError) return null;
  return (
    <aside className="mx-auto w-full max-w-5xl space-y-2 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
      <p role="status">{notice.blocked.length ? t["sync.conflict"] : notice.storageError ? t["sync.storageError"] : t["sync.pendingError"]}</p>
      {notice.error && <button type="button" className="min-h-8 underline" onClick={() => actions.current?.retry()}>{t["sync.retry"]}</button>}
      {(notice.storageError || notice.error || notice.blocked.length > 0) && <button type="button" className="min-h-8 underline" onClick={() => actions.current?.download()}>{t["sync.downloadDrafts"]}</button>}
      {!!notice.blocked.length && (
        <ul className="space-y-2">
          {notice.blocked.map(({ id, name, canCopy, reason }) => (
            <li key={id} className="flex flex-wrap items-center gap-x-4">
              <span>{name}{reason === "invalid" ? ` — ${t["sync.invalidDraft"]}` : ""}</span>
              {canCopy && reason === "conflict" && <button type="button" className="min-h-8 underline" aria-label={`${t["sync.keepCopy"]}: ${name}`} onClick={() => actions.current?.recover(id, true, t["budgets.copySuffix"])}>{t["sync.keepCopy"]}</button>}
              <button type="button" className="min-h-8 underline" aria-label={`${t["sync.useSaved"]}: ${name}`} onClick={() => actions.current?.recover(id, false, "")}>{t["sync.useSaved"]}</button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}