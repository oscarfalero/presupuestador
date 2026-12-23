"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Budget } from "@/lib/budget-types";
import { useLocale, useStrings } from "@/lib/locale";
import { managedBudgetHref } from "@/lib/managed-navigation";
import { createDraftBudgetStore, useBudgetStore } from "@/lib/store";
import { isCloudEnabled } from "@/lib/supabase";
import { useSyncStore, type BudgetScope } from "@/lib/sync-status";
import { BudgetEditorCanvas } from "./BudgetEditorLoader";
import { EditorBudgetStore } from "./editor-budget-store";
import { fetchDraftBudget, isCurrentDraftScope, postDraftCreate, serializeDraftCreate, syncReviewedBudget, watchDraftScope } from "./budget-draft-client";
import styles from "./BudgetEditor.module.css";

type Entry = { chatId: string; turnId: string };
type LoadResult = Awaited<ReturnType<typeof fetchDraftBudget>> | { status: "unavailable" };
type SaveState = "ready" | "saving" | "retry" | "invalid" | "forbidden" | "conflict" | "opening" | "openRetry" | "missing";

const copy = {
  es: {
    label: "Borrador", title: "Revisar borrador", loading: "Cargando borrador…",
    unavailable: "No se pudo cargar el borrador. Inténtalo de nuevo.",
    forbidden: "El borrador no está disponible en esta sesión.",
    notFound: "Este borrador ya no está disponible.",
    ready: "Revisa y edita el borrador. No se guardará hasta que lo confirmes.",
    save: "Guardar presupuesto", saving: "Guardando presupuesto…", retrySave: "Reintentar guardado",
    retry: "No se pudo confirmar el guardado. Puedes reintentar con los mismos cambios.",
    invalid: "No se pudo guardar el borrador. Revisa los datos del presupuesto y vuelve a intentarlo.",
    conflict: "Ya hay un guardado con este identificador. No se ha sobrescrito ningún presupuesto.",
    open: "Abrir presupuesto existente", opening: "Abriendo presupuesto…", retryOpen: "Reintentar apertura",
    openRetry: "No se pudo abrir el presupuesto. Reintenta la apertura sin volver a guardarlo.",
    missing: "No hay un presupuesto guardado disponible para abrir. No se ha sobrescrito ningún presupuesto.",
    leave: "Los cambios que no hayas guardado se perderán al salir. ¿Quieres continuar?",
    existing: "Ya existe un presupuesto guardado a partir de este borrador.",
  },
  en: {
    label: "Draft", title: "Review draft", loading: "Loading draft…",
    unavailable: "The draft could not be loaded. Try again.",
    forbidden: "The draft is not available in this session.",
    notFound: "This draft is no longer available.",
    ready: "Review and edit the draft. It will not be saved until you confirm.",
    save: "Save budget", saving: "Saving budget…", retrySave: "Retry save",
    retry: "The save could not be confirmed. You can retry with the same changes.",
    invalid: "Could not save the draft. Check the budget details and try again.",
    conflict: "This ID has already been used for a save. No budget was overwritten.",
    open: "Open existing budget", opening: "Opening budget…", retryOpen: "Retry opening budget",
    openRetry: "The budget could not be opened. Try opening it again without saving it again.",
    missing: "No saved budget is available to open. No budget was overwritten.",
    leave: "Unsaved changes will be lost if you leave. Continue?",
    existing: "A budget has already been saved from this draft.",
  },
};

export function BudgetDraftReview(entry: Entry) {
  const scope = useSyncStore((state) => state.budgetReady ? state.budgetScope : null);
  const ready = useSyncStore((state) => state.budgetReady);
  const status = useSyncStore((state) => state.status);
  if (!scope) {
    if (!isCloudEnabled() || ready) return <DraftFeedback state="forbidden" />;
    return status === "error"
      ? <DraftFeedback state="unavailable" retry={() => window.location.reload()} />
      : <DraftFeedback state="loading" />;
  }
  return <ScopedReview key={`${scope.userId}:${scope.accountId}:${entry.chatId}:${entry.turnId}`} scope={scope} {...entry} />;
}

function DraftFeedback({ state, retry }: { state: "loading" | "forbidden" | "missing" | "unavailable"; retry?: () => void }) {
  const t = copy[useLocale()];
  const strings = useStrings();
  return (
    <div className={styles.feedback}>
      <h1>{t.title}</h1>
      <p role={state === "loading" ? "status" : "alert"}>{state === "missing" ? t.notFound : t[state]}</p>
      {retry && <button className={styles.secondary} type="button" onClick={retry}>{strings["sync.retry"]}</button>}
      <p><Link href="/">{strings["budgets.backToList"]}</Link></p>
    </div>
  );
}

function ScopedReview({ scope, chatId, turnId }: Entry & { scope: BudgetScope }) {
  const [request, setRequest] = useState(0);
  const [load, setLoad] = useState<{ scope: BudgetScope; result: LoadResult } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = watchDraftScope(scope, controller);
    function finish(result: LoadResult) {
      if (!controller.signal.aborted) setLoad({ scope, result });
    }
    void fetchDraftBudget(chatId, turnId, scope, controller.signal).then(finish, () => finish({ status: "unavailable" }));
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [scope, chatId, turnId, request]);

  if (load?.scope !== scope) return <DraftFeedback state="loading" />;
  const { result } = load;
  if (result.status !== "loaded") return <DraftFeedback state={result.status} retry={result.status === "unavailable" ? () => {
    setLoad(null);
    setRequest((n) => n + 1);
  } : undefined} />;
  return <ReviewEditor draft={result.draft} scope={scope} />;
}

function ReviewEditor({ draft, scope }: { draft: Budget; scope: BudgetScope }) {
  const [store] = useState(() => createDraftBudgetStore(draft));
  const alreadySaved = useBudgetStore((state) => Boolean(state.budgets[draft.id]));
  const [state, setState] = useState<SaveState>(() => alreadySaved ? "conflict" : "ready");
  const changed = useStore(store, (value) => value.budgets[draft.id] !== draft);
  const frozenBody = useRef<string | null>(null);
  const [acknowledgedVersion, setAcknowledgedVersion] = useState<number | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const router = useRouter();
  const t = copy[useLocale()];
  const id = draft.id;
  const mustWarn = acknowledgedVersion === null && (changed || state === "retry" || state === "saving");

  useEffect(() => {
    if (!mustWarn) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [mustWarn]);

  useLayoutEffect(() => {
    const cancel = () => attempt.current?.abort();
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, []);

  async function submit() {
    if (attempt.current || !isCurrentDraftScope(scope) || state === "missing" || state === "forbidden") return;
    let opening = state === "conflict" || state === "openRetry";
    let version = acknowledgedVersion ?? 0;
    if (opening && mustWarn && !window.confirm(t.leave)) return;
    if (!opening && !frozenBody.current) {
      // Inline fields commit on blur. Some browsers don't focus a clicked button.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused.matches("input, textarea, select, [contenteditable=true]") && focused.closest("[data-budget-draft-editor]")) focused.blur();
      const invalid = document.querySelector<HTMLElement>("[data-budget-draft-editor] :is(input,textarea,select):invalid");
      if (invalid) {
        invalid.focus();
        setState("invalid");
        return;
      }
    }
    const controller = new AbortController();
    attempt.current = controller;
    const unsubscribe = watchDraftScope(scope, controller);
    const current = () => !controller.signal.aborted && isCurrentDraftScope(scope);
    setState(opening ? "opening" : "saving");
    try {
      if (!opening) {
        // Retry exactly what was approved: a lost response may have committed the create.
        frozenBody.current ??= serializeDraftCreate(id, store.getState().budgets[id]);
        const result = await postDraftCreate(frozenBody.current, scope, controller.signal);
        if (!current()) return;
        if (result.status !== "applied") {
          if (result.status === "invalid") frozenBody.current = null;
          setState(result.status);
          return;
        }
        version = result.version;
        setAcknowledgedVersion(version);
        opening = true;
        setState("opening");
      }
      const available = await syncReviewedBudget(id, scope, controller.signal, version);
      if (!current()) return;
      if (!available) {
        setState("missing");
        return;
      }
      const href = managedBudgetHref(id);
      if (href) router.replace(href);
    } catch {
      if (current()) setState(opening ? "openRetry" : "retry");
    } finally {
      unsubscribe();
      attempt.current = null;
    }
  }

  if (state === "forbidden") return <DraftFeedback state="forbidden" />;
  const pending = state === "saving" || state === "opening";
  const locked = state !== "ready" && state !== "invalid";
  const canAct = state !== "missing";
  const action = state === "conflict" ? t.open : state === "openRetry" ? t.retryOpen : state === "retry" ? t.retrySave : pending ? t[state] : t.save;
  return (
    <EditorBudgetStore value={store}>
      <BudgetEditorCanvas budgetId={id} draft={{
        label: t.label,
        locked,
        onLeave: (event) => {
          if ((mustWarn || (acknowledgedVersion === null && store.getState().budgets[id] !== draft)) && !window.confirm(t.leave)) {
            event.preventDefault();
            return;
          }
          attempt.current?.abort();
        },
        action: canAct ? <button className={styles.primary} type="button" aria-disabled={pending || undefined}
          onClick={() => { if (!pending) void submit(); }}>{action}</button> : null,
        feedback: <div className={styles.draftFeedback}>
          <p role="status">{pending || state === "ready" ? t[state] : null}</p>
          <p role="alert">{pending || state === "ready" ? null : state === "conflict" && alreadySaved && !changed ? t.existing : t[state]}</p>
        </div>,
      }} />
    </EditorBudgetStore>
  );
}
