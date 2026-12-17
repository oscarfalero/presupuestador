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
  acknowledgeBudget, fetchBudgetPage, nextBudgetMutation, orderVersionedRows,
  parseBudgetChangeHint, reconcileBudgetVersion, stageBudget,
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
    const received = new Map<string, number>();
    const hints = new Map<string, number>();
    const heldWhileEditing = new Set<string>();
    const verifyAfterReplay = new Set<string>();
    const lifetime = new AbortController();
    let catchUp = false;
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

    function readPage(params?: URLSearchParams) {
      return fetchBudgetPage(params, AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]));
    }

    async function readSnapshot(first?: Initial) {
      let page = first ?? await readPage();
      assertScope(page);
      const rows = [...page.rows];
      while (page.after && alive()) {
        const cursor = page.after;
        page = await readPage(new URLSearchParams({ after: cursor }));
        assertScope(page);
        if (page.after === cursor) throw new Error("Duplicate budget cursor");
        rows.push(...page.rows);
      }
      return rows;
    }

    function schedule(delay = 600) {
      clearTimeout(timer);
      timer = setTimeout(() => { void flush(); }, delay);
    }

    function requestCatchUp() {
      if (!alive()) return;
      catchUp = true;
      schedule(0);
    }

    function receiveHint(payload: unknown) {
      const hint = parseBudgetChangeHint(payload);
      if (!alive() || !hint || hint.version <= Math.max(versions.get(hint.id) ?? 0, received.get(hint.id) ?? 0)) return;
      hints.set(hint.id, Math.max(hints.get(hint.id) ?? 0, hint.version));
      if (hints.size >= 32) { hints.clear(); catchUp = true; }
      schedule(0);
    }

    function onEditorBlur() {
      for (const id of heldWhileEditing) if (!hints.has(id)) hints.set(id, 0);
      if (heldWhileEditing.size) { heldWhileEditing.clear(); schedule(0); }
    }

    function onVisible() {
      if (document.visibilityState === "visible") requestCatchUp();
    }

    function applyRemote(updates: ReadonlyMap<string, { row?: VersionedRow; notifiedVersion?: number }>) {
      if (!alive()) return;
      const focused = document.activeElement;
      const editingId = focused?.matches("input, textarea, [contenteditable=true]")
        ? focused.closest<HTMLElement>("[data-budget-editor]")?.dataset.budgetEditor : undefined;
      const current = useBudgetStore.getState();
      let documents: Map<string, Budget> | undefined;
      let blocked = false;
      for (const [id, { row, notifiedVersion }] of updates) {
        const entry = pending.get(id);
        const decision = reconcileBudgetVersion(versions.get(id), row?.version, entry);
        if (decision === "replay") { verifyAfterReplay.add(id); continue; }
        if ((decision === "replace" || decision === "remove") && id === editingId) {
          // Inline fields may still hold an uncommitted draft outside Zustand.
          heldWhileEditing.add(id);
          continue;
        }
        const watermark = Math.max(row?.version ?? 0, notifiedVersion ?? 0);
        if (watermark > (received.get(id) ?? 0)) received.set(id, watermark);
        if (decision === "conflict" && entry && entry.blocked !== "conflict") {
          pending.set(id, { ...entry, blocked: "conflict" });
          blocked = true;
        }
        if (decision !== "replace" && decision !== "remove") continue;
        documents ??= new Map(Object.entries(current.budgets));
        if (row) {
          versions.set(id, row.version);
          documents.set(id, { ...row.document, id });
        } else {
          versions.delete(id);
          documents.delete(id);
        }
      }
      if (documents) {
        const order = [...new Set([...current.order, ...documents.keys()])];
        applying = true;
        try {
          useBudgetStore.setState(mergePersistedState({ budgets: Object.fromEntries(documents), order, activeId: current.activeId }, current));
        } finally { applying = false; }
      }
      if (blocked) persist();
    }

    async function refreshRemote() {
      const batch = new Map(hints);
      const full = catchUp;
      catchUp = false;
      if (full) {
        // Scan only on join/reconnect, never on a regular notification.
        const rows = await readSnapshot();
        const updates = new Map<string, { row?: VersionedRow }>();
        for (const id of [...versions.keys(), ...pending.keys()]) updates.set(id, {});
        for (const row of orderVersionedRows(rows)) updates.set(row.id, { row });
        applyRemote(updates);
      }
      for (const [id, version] of batch) {
        if (!alive()) return;
        if (!version || version > Math.max(versions.get(id) ?? 0, received.get(id) ?? 0)) {
          const page = await readPage(new URLSearchParams({ id }));
          assertScope(page);
          const row = page.rows[0];
          if (row && row.version < version) throw new Error("Budget read is behind its notification");
          applyRemote(new Map([[id, { row, notifiedVersion: version }]]));
        }
        // Keep newer signals that arrived during the read, and leave unread hints
        // queued if a request failed so a later retry can recover them.
        if (hints.get(id) === version) hints.delete(id);
      }
    }

    async function flush() {
      if (running || !alive() || !useSyncStore.getState().budgetReady) return;
      running = true;
      networkError = false;
      let refreshFailed = false;
      try {
        if (catchUp || hints.size) {
          try { await refreshRemote(); }
          catch { catchUp = refreshFailed = true; }
        }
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
            signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
          });
          if (!alive()) return;
          const result = await response.json() as { status: string; version?: number };
          if (!alive()) return;
          const latest = pending.get(id)!;
          if (response.ok && result.status === "applied" && Number.isSafeInteger(result.version)) {
            const version = result.version!;
            if (mutation.action === "delete") versions.delete(id);
            else versions.set(id, version);
            received.set(id, Math.max(received.get(id) ?? 0, version));
            if (verifyAfterReplay.delete(id) && !hints.has(id)) hints.set(id, 0);
            const remainder = acknowledgeBudget(latest, mutation, version);
            if (remainder) pending.set(id, remainder);
            else pending.delete(id);
          } else if (["conflict", "not_found", "idempotency_conflict"].includes(result.status)) {
            verifyAfterReplay.delete(id);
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
          if ((catchUp || hints.size) && (!refreshFailed || (navigator.onLine && document.visibilityState === "visible"))) {
            schedule(refreshFailed ? 5_000 : 0);
          } else if (!networkError && hasWork) schedule();
        }
      }
    }

    async function recover(id: string, copy: boolean, suffix: string) {
      const entry = pending.get(id);
      if (!entry?.blocked) return;
      try {
        const page = await readPage(new URLSearchParams({ id }));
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
        if (!hints.has(id)) hints.set(id, 0);
        schedule(0);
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

    const boot = async () => {
      const profilePromise = companyIo.load(initial.userId).then((value) => ({ value }), () => ({ value: null, failed: true }));
      const rows = await readSnapshot(initial);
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
        if (changed) {
          if (pending.size && useSyncStore.getState().status === "synced") setStatus("saving");
          persist();
          schedule();
        }
      }), useCompanyStore.subscribe(() => schedule()), useSyncStore.subscribe(({ savedHint }, previous) => {
        if (savedHint && savedHint !== previous.savedHint && savedHint.userId === initial.userId && savedHint.accountId === initial.accountId) receiveHint(savedHint);
      }));
      actions.current = { retry: () => { void flush(); }, recover: (id, copy, suffix) => { void recover(id, copy, suffix); }, download };
      window.addEventListener("online", requestCatchUp);
      document.addEventListener("visibilitychange", onVisible);
      document.addEventListener("focusout", onEditorBlur);
      setBudgetReady(true);
      if (pending.size) { updateNotice(); schedule(); }
      else setStatus("synced");
      if (storageError) updateNotice();
      const channel = client.channel(`budget-changes:${initial.accountId}`, { config: { private: true } })
        .on("broadcast", { event: "budget_changed" }, ({ payload }) => receiveHint(payload))
        .subscribe((status) => { if (status === "SUBSCRIBED") requestCatchUp(); });
      unsubs.push(() => { void client.removeChannel(channel); });
    };

    void boot().catch(() => { if (alive()) setStatus("error"); });
    return () => {
      cancelled = true;
      lifetime.abort();
      clearTimeout(timer);
      unsubs.forEach((unsub) => unsub());
      window.removeEventListener("online", requestCatchUp);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusout", onEditorBlur);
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