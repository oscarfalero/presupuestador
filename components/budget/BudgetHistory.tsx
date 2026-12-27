"use client";

import { useCallback, useId, useRef, useState } from "react";
import { fetchBudgetHistory, restoreBudgetVersion, type BudgetHistoryPage, type BudgetRestore } from "@/lib/budget-history-browser";
import { formatDateTime } from "@/lib/format";
import { uid } from "@/lib/budget-types";
import { fmt } from "@/lib/i18n";
import { useLocale, useStrings } from "@/lib/locale";
import { useBudgetStore } from "@/lib/store";
import { useSyncStore, type BudgetScope } from "@/lib/sync-status";
import editorStyles from "./BudgetEditor.module.css";
import styles from "./BudgetHistory.module.css";

export function BudgetHistory({ id }: { id: string }) {
  const scope = useSyncStore((state) => state.budgetScope);
  return scope ? <HistoryDialog key={`${scope.userId}:${scope.accountId}:${id}`} scope={scope} id={id} /> : null;
}

function HistoryDialog({ scope, id }: { scope: BudgetScope; id: string }) {
  const t = useStrings();
  const locale = useLocale();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const focusCancel = useCallback((button: HTMLButtonElement | null) => { button?.focus(); }, []);
  const request = useRef<"load" | "restore" | null>(null);
  const [busy, setBusy] = useState<"load" | "restore" | null>(null);
  const [page, setPage] = useState<BudgetHistoryPage | null>(null);
  const [loadError, setLoadError] = useState<{ before?: number } | null>(null);
  const [operation, setOperation] = useState<BudgetRestore | null>(null);
  const [outcome, setOutcome] = useState<"conflict" | "rejected" | "retry" | null>(null);
  const [restoredVersion, setRestoredVersion] = useState<number | null>(null);
  const synced = useSyncStore((state) => state.budgetReady && state.status === "synced");

  function scopeMatches() {
    const current = useSyncStore.getState().budgetScope;
    return current?.userId === scope.userId && current.accountId === scope.accountId;
  }

  async function load(before?: number) {
    if (request.current || !scopeMatches()) return;
    request.current = "load";
    setBusy("load");
    setLoadError(null);
    if (before === undefined) setPage(null);
    try {
      let next = await fetchBudgetHistory(scope, id, before);
      if (before !== undefined && next.currentVersion !== page?.currentVersion && scopeMatches()) {
        next = await fetchBudgetHistory(scope, id);
        before = undefined;
      }
      if (!scopeMatches()) return;
      setPage((previous) => {
        if (before === undefined || !previous) return next;
        const seen = new Set(previous.versions.map(({ version }) => version));
        return { ...next, versions: [...previous.versions, ...next.versions.filter(({ version }) => !seen.has(version))] };
      });
    } catch {
      setLoadError({ before });
    } finally {
      request.current = null;
      setBusy(null);
    }
  }

  async function restore() {
    if (!operation || request.current || !scopeMatches()) return;
    const sync = useSyncStore.getState();
    // Recheck synchronously: blurring an inline field can queue a save before React rerenders.
    if (!sync.budgetReady || sync.status !== "synced" || !useBudgetStore.getState().budgets[id]) return;
    request.current = "restore";
    setBusy("restore");
    let refresh = false;
    try {
      const result = await restoreBudgetVersion(scope, operation);
      if (!scopeMatches()) return;
      closeButton.current?.focus();
      setOperation(null);
      if (result.status === "applied") {
        useSyncStore.getState().reportSavedBudget({ ...scope, id, version: result.version });
        setRestoredVersion(result.version);
        setOutcome(null);
        refresh = true;
      } else {
        setOutcome(result.status);
      }
    } catch {
      // A lost response may have applied the write. Retry the exact same payload and UUID.
      setOutcome("retry");
    } finally {
      request.current = null;
      setBusy(null);
    }
    if (refresh) void load();
  }

  function open() {
    dialog.current?.showModal();
    if (outcome !== "retry") {
      setOutcome(null);
      setRestoredVersion(null);
      void load();
    }
  }

  function close() {
    if (request.current === "restore") return;
    dialog.current?.close();
    if (outcome !== "retry") setOperation(null);
  }

  const blocked = !synced || !!busy || !!outcome || !!loadError;

  return (
    <>
      <button type="button" className={editorStyles.secondary} aria-haspopup="dialog" onClick={open}>
        {t["history.title"]}
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}
        onCancel={(event) => { if (request.current === "restore") event.preventDefault(); }}
        onClose={() => { if (outcome !== "retry") setOperation(null); }}>
        <header className={styles.heading}>
          <h1 id={titleId}>{t["history.title"]}</h1>
          <button type="button" ref={closeButton} className={editorStyles.secondary} aria-disabled={busy === "restore"} onClick={close}>
            {t["history.close"]}
          </button>
        </header>
        <div role="status" className={styles.status}>
          {busy === "restore" ? <p>{t["history.restoring"]}</p> : null}
          {restoredVersion !== null ? <p>{fmt(t["history.restored"], { version: restoredVersion })}</p> : null}
          {!synced ? <p>{t["history.unsynced"]}</p> : null}
          {busy === "load" ? <p>{t["history.loading"]}</p> : null}
        </div>
        {outcome ? <p role="alert" className={styles.error}>{t[`history.${outcome}`]}</p> : null}
        {operation ? (
          <section className={styles.confirm} aria-labelledby={`${titleId}-confirm`}>
            <h2 id={`${titleId}-confirm`}>{fmt(t["history.confirmTitle"], { version: operation.sourceVersion })}</h2>
            <p>{t["history.confirmBody"]}</p>
            <div className={styles.actions}>
              {outcome !== "retry" ? <button type="button" className={editorStyles.secondary} aria-disabled={!!busy}
                ref={focusCancel} onClick={() => {
                  if (request.current) return;
                  setOperation(null);
                  selectedButton.current?.focus();
                }}>{t["history.cancel"]}</button> : null}
              <button type="button" className={editorStyles.primary} aria-disabled={!synced || !!busy} onClick={() => void restore()}>
                {t[outcome === "retry" ? "history.retryRestore" : "history.restore"]}
              </button>
            </div>
          </section>
        ) : null}
        {outcome === "conflict" || outcome === "rejected" ? (
          <button type="button" className={editorStyles.secondary} onClick={() => {
            closeButton.current?.focus();
            setOutcome(null);
            void load();
          }}>{t["history.refresh"]}</button>
        ) : null}
        {loadError ? <div className={styles.actions}>
          <p role="alert" className={styles.error}>{t["history.loadError"]}</p>
          <button type="button" className={editorStyles.secondary} onClick={() => {
            closeButton.current?.focus();
            void load(loadError.before);
          }}>{t["history.retryLoad"]}</button>
        </div> : null}
        {page && !page.versions.length ? <p>{t["history.empty"]}</p> : null}
        {page?.versions.length ? (
          <ol className={styles.versions}>
            {page.versions.map(({ version, createdAt, channel }) => (
              <li key={version}>
                <div>
                  <strong>{fmt(t["history.version"], { version })}</strong>
                  {version === page.currentVersion ? <span className={styles.current}>{t["history.current"]}</span> : null}
                  <div className={styles.meta}>
                    {createdAt ? <time dateTime={createdAt}>{formatDateTime(createdAt, locale)}</time> : null}
                    <span>{t[channel === "web" ? "history.web" : channel === "assistant" ? "history.assistant" : channel === "legacy" ? "history.legacy" : "history.other"]}</span>
                  </div>
                </div>
                {version < page.currentVersion ? (
                  <button type="button" className={editorStyles.secondary} aria-disabled={blocked || !!operation}
                    aria-label={fmt(t["history.confirmTitle"], { version })} onClick={(event) => {
                      if (blocked || operation || request.current) return;
                      selectedButton.current = event.currentTarget;
                      setRestoredVersion(null);
                      setOperation({ id, sourceVersion: version, expectedVersion: page.currentVersion, operationId: uid() });
                    }}>{t["history.restore"]}</button>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
        {page?.nextBefore != null ? <button type="button" className={editorStyles.secondary}
          aria-disabled={!!busy || !!operation || !!outcome || !!loadError} onClick={() => {
            if (!busy && !operation && !outcome && !loadError && page.nextBefore != null) void load(page.nextBefore);
          }}>{t["history.more"]}</button> : null}
      </dialog>
    </>
  );
}
