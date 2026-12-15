"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLocale } from "@/lib/locale";
import { uid } from "@/lib/budget-types";
import { useSyncStore, type BudgetScope } from "@/lib/sync-status";
import type { AssistantSavedTurn } from "@/lib/assistant-turn-store";
import { AttachmentPicker, AttachmentStatus, useAssistantAttachment } from "./AssistantAttachment";

type Message = { requestId: string; role: "user" | "assistant"; content: string; budgetId?: string };
type Capability = { connected: boolean; demo?: boolean; attachments?: boolean };
const copy = {
  es: {
    title: "Asistente", close: "Plegar asistente", conversation: "Conversación", input: "Mensaje para el asistente", send: "Enviar mensaje",
    stub: "Escribe un mensaje…", ask: "¿Qué presupuesto quieres crear?", edit: "¿Qué quieres cambiar de este presupuesto?",
    example: "Por ejemplo: Prepara un presupuesto para pintar un piso de 80 m².",
    editExample: "Por ejemplo: Cambia la cantidad del alicatado a 18 m².", working: "Preparando respuesta…",
    preview: "El modelo todavía no está conectado.", demo: "Modo de prueba local · Los cambios se guardan en los datos ficticios.", error: "No se pudo responder. El mensaje sigue en el campo para que puedas reintentar.",
    limited: "Se alcanzó el límite de mensajes. Espera un minuto y vuelve a intentar.",
    conflict: "El presupuesto cambió mientras trabajaba. No sobrescribí nada. Vuelve a pedir el cambio.",
    context: "No pude editar ese presupuesto. Comprueba que esté abierto y precisa el cambio.",
    noRevision: "No encontré ese estado anterior de la partida en el historial disponible.",
    attachmentError: "No pude responder sobre el archivo. No hice cambios en el presupuesto.",
    openBudget: "Abrir presupuesto", history: "Tu historial reciente es privado y se conserva durante 30 días.",
    historyError: "No se pudo cargar el historial. Puedes plegar el chat y volver a abrirlo.", inProgress: "Ese mensaje todavía se está procesando. Espera un momento y vuelve a intentar.",
  },
  en: {
    title: "Assistant", close: "Minimize assistant", conversation: "Conversation", input: "Message to the assistant", send: "Send message",
    stub: "Write a message…", ask: "What budget would you like to create?", edit: "What would you like to change about this budget?",
    example: "For example: Prepare a budget for painting an 80 m² apartment.",
    editExample: "For example: Change the tiling quantity to 18 m².", working: "Preparing a reply…",
    preview: "The model is not connected yet.", demo: "Local demo · Changes are saved to fictional data.", error: "Could not reply. Your message is still in the field so you can retry.",
    limited: "Message limit reached. Wait a minute before trying again.",
    conflict: "The budget changed while I was working. I didn't overwrite it. Ask for the change again.",
    context: "I couldn't edit that budget. Check that it is open and clarify the change.",
    noRevision: "I couldn't find that earlier state of the item in the available history.",
    attachmentError: "I couldn't answer about the file. I didn't change the budget.",
    openBudget: "Open budget", history: "Your recent history is private and kept for 30 days.",
    historyError: "Couldn't load your history. Minimize and reopen the chat to try again.", inProgress: "That message is still being processed. Wait a moment and retry.",
  },
};

export function BudgetAssistant() {
  const scope = useSyncStore((state) => state.budgetScope);
  return scope ? <AssistantSession key={`${scope.userId}:${scope.accountId}`} scope={scope} /> : null;
}

function AssistantSession({ scope }: { scope: BudgetScope }) {
  const locale = useLocale();
  const t = copy[locale];
  const pathname = usePathname();
  const encodedId = /^\/budgets\/([^/]+)$/.exec(pathname)?.[1];
  let budgetId: string | null = null;
  if (encodedId) {
    try { budgetId = decodeURIComponent(encodedId); } catch { /* Invalid route IDs aren't sent. */ }
  }
  const eligible = pathname === "/" || budgetId !== null;
  const key = budgetId ? `budget:${budgetId}` : "new";
  const id = useId();
  const [capability, setCapability] = useState<Capability | null>(null);
  const [open, setOpen] = useState(false);
  const [threads, setThreads] = useState<Map<string, AssistantSavedTurn[]>>(() => new Map());
  const [historyErrorKey, setHistoryErrorKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Map<string, string>>(() => new Map());
  const [pending, setPending] = useState<{ key: string; content: string; requestId: string } | null>(null);
  const [notice, setNotice] = useState<{ key: string; status: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const retries = useRef(new Map<string, { message: string; locale: "en" | "es"; attachmentId?: string; id: string }>());
  const attachment = useAssistantAttachment(scope, key, Boolean(capability?.attachments && open && eligible));
  const attachmentId = attachment.current?.status === "completed" ? attachment.current.id : undefined;
  const attachmentPending = Boolean(attachment.current && !attachmentId);
  const history = threads.get(key);
  const draft = drafts.get(key) ?? "";

  useEffect(() => {
    const controller = new AbortController();
    const headers = { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
    void fetch("/api/budget-assistant", { headers, cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (response.ok && !controller.signal.aborted) setCapability(await response.json() as Capability);
    }, () => undefined).catch(() => undefined);
    return () => { controller.abort(); activeRequest.current?.abort(); };
  }, [scope]);

  useEffect(() => {
    if (!open || !eligible) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ history: "1" });
    if (budgetId) query.set("budgetId", budgetId);
    async function readHistory() {
      try {
        const response = await fetch(`/api/budget-assistant?${query}`, { cache: "no-store",
          headers: { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId }, signal: controller.signal });
        if (!response.ok) throw new Error("Unavailable history");
        const data = await response.json() as { turns: AssistantSavedTurn[] };
        if (controller.signal.aborted) return;
        setHistoryErrorKey((current) => current === key ? null : current);
        setThreads((existing) => {
          const next = new Map(existing);
          const loaded = new Set(data.turns.map((turn) => turn.requestId));
          // A reply may finish while this GET is in flight. Keep newer local receipts without duplicating them.
          next.delete(key);
          next.set(key, [...data.turns, ...(existing.get(key) ?? []).filter((turn) => !loaded.has(turn.requestId))].slice(-20));
          if (next.size > 12) next.delete(next.keys().next().value!);
          return next;
        });
      } catch { if (!controller.signal.aborted) setHistoryErrorKey(key); }
    }
    void readHistory();
    return () => controller.abort();
  }, [scope, open, eligible, budgetId, key]);

  useEffect(() => {
    if (!eligible && dialog.current?.open) dialog.current.close();
  }, [eligible]);

  useEffect(() => {
    if (open && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, history, pending, key]);

  function updateDraft(content: string) {
    setDrafts((existing) => {
      const next = new Map(existing);
      if (content) next.set(key, content); else next.delete(key);
      return next;
    });
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || activeRequest.current || !capability?.connected || attachmentPending) return;
    const controller = new AbortController();
    const previous = retries.current.get(key);
    const requestId = previous?.message === message && previous.locale === locale && previous.attachmentId === attachmentId ? previous.id : uid();
    retries.current.set(key, { message, locale, attachmentId, id: requestId });
    activeRequest.current = controller;
    setPending({ key, content: message, requestId });
    setNotice(null);
    try {
      const response = await fetch("/api/budget-assistant", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId },
        body: JSON.stringify({ requestId, message, locale, budgetId, attachmentId }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(27_000)]),
      });
      const result = await response.json() as { status: string; message?: string; budgetId?: string; version?: number };
      if (!response.ok || result.status !== "ok" || !result.message) { setNotice({ key, status: result.status }); return; }
      retries.current.delete(key);
      if (result.budgetId && result.version && !controller.signal.aborted) {
        useSyncStore.getState().reportSavedBudget({ ...scope, id: result.budgetId, version: result.version });
      }
      const reply: AssistantSavedTurn["reply"] = { status: "ok", message: result.message, budgetId: result.budgetId, version: result.version };
      setThreads((existing) => {
        const next = new Map(existing);
        next.delete(key);
        const previous = existing.get(key) ?? [];
        next.set(key, previous.some((turn) => turn.requestId === requestId) ? previous : [...previous, { requestId, message, reply }].slice(-20));
        if (next.size > 12) next.delete(next.keys().next().value!);
        return next;
      });
      updateDraft("");
    } catch { if (!controller.signal.aborted) setNotice({ key, status: "unavailable" }); }
    finally { activeRequest.current = null; setPending(null); }
  }

  if (!capability) return null;
  const messages: Message[] = (history ?? []).flatMap((turn) => [
    { requestId: turn.requestId, role: "user", content: turn.message },
    { requestId: turn.requestId, role: "assistant", content: turn.reply.message,
      budgetId: turn.reply.budgetId !== budgetId ? turn.reply.budgetId : undefined },
  ]);
  if (pending?.key === key && !history?.some((turn) => turn.requestId === pending.requestId)) {
    messages.push({ requestId: pending.requestId, role: "user", content: pending.content });
  }
  const messageError = notice?.key === key ? notice.status : null;
  const feedback = messageError === "limited" ? t.limited : messageError === "in_progress" ? t.inProgress : messageError === "conflict" ? t.conflict :
    messageError === "no_revision" ? t.noRevision : messageError === "attachment_unavailable" ? t.attachmentError :
    messageError === "context_unavailable" || messageError === "not_found" ? t.context : messageError ? t.error : null;
  return (
    <>
      {eligible && !open && <button ref={launcher} type="button" aria-haspopup="dialog" aria-controls={id}
        onClick={() => { dialog.current?.show(); setOpen(true); composer.current?.focus(); }}
        className="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 inline-flex min-h-11 items-center gap-2 rounded-full bg-zinc-900 px-4 text-sm font-medium text-white shadow-lg hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300 sm:right-6">
        <ChatIcon />{t.title}
      </button>}
      <dialog ref={dialog} id={id} aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}
        onClose={() => { setOpen(false); requestAnimationFrame(() => launcher.current?.focus()); }}
        onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) dialog.current?.close(); }}
        className="fixed inset-auto right-3 bottom-[max(.75rem,env(safe-area-inset-bottom))] z-50 m-0 h-[min(32rem,calc(100dvh-1.5rem))] max-h-none w-[min(25rem,calc(100%-1.5rem))] max-w-none flex-col overflow-hidden rounded-2xl bg-white text-zinc-950 shadow-[0_12px_42px_-14px_#0005] open:flex dark:bg-zinc-900 dark:text-zinc-100 dark:shadow-[0_12px_42px_-14px_#000c] sm:right-6 sm:bottom-6">
        <header className="flex min-h-14 shrink-0 items-center justify-between border-b border-zinc-200 py-1 pr-2 pl-4 dark:border-zinc-700">
          <h2 id={`${id}-title`} className="text-sm font-semibold">{t.title}</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label={t.close} className="grid size-11 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="size-5" aria-hidden="true"><path d="M6 12h12" /></svg>
          </button>
        </header>
        <p id={`${id}-hint`} className="sr-only">{t.history}</p>
        <div ref={log} role="log" aria-label={t.conversation} className="min-h-0 flex-1 space-y-4 overflow-auto overscroll-contain px-4 py-4 text-[.925rem] leading-relaxed">
          {!messages.length && <div className="pt-3"><p className="text-base font-semibold text-pretty">{budgetId ? t.edit : t.ask}</p><p className="mt-2 text-sm text-pretty text-zinc-600 dark:text-zinc-400">{budgetId ? t.editExample : t.example}</p></div>}
          {messages.map((message) => <div key={`${message.requestId}:${message.role}`} className={message.role === "user" ? "ml-auto max-w-[88%] rounded-2xl bg-zinc-100 px-3 py-2 dark:bg-zinc-800" : "mr-4"}>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
            {message.budgetId && <Link href={`/budgets/${encodeURIComponent(message.budgetId)}`} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4" onClick={() => dialog.current?.close()}>{t.openBudget}</Link>}
          </div>)}
        </div>
        <div className="shrink-0 border-t border-zinc-200 p-3 dark:border-zinc-700">
          {pending?.key === key && <p role="status" className="mb-2 text-xs text-zinc-600 dark:text-zinc-400">{t.working}</p>}
          {(!capability.connected || capability.demo) && <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-400" id={`${id}-preview`}>{capability.demo ? t.demo : t.preview}</p>}
          {historyErrorKey === key && <p role="status" className="mb-2 text-xs text-zinc-600 dark:text-zinc-400">{t.historyError}</p>}
          {feedback && <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-300">{feedback}</p>}
          {attachment.current && <AttachmentStatus current={attachment.current} onRetry={attachment.retry} onRemove={attachment.remove} />}
          <form onSubmit={(event) => void send(event)} className="flex items-end gap-1 rounded-xl border border-zinc-300 bg-zinc-50 p-1.5 focus-within:ring-2 focus-within:ring-zinc-500 dark:border-zinc-700 dark:bg-zinc-800/60">
            <label htmlFor={`${id}-input`} className="sr-only">{t.input}</label>
            <textarea ref={composer} id={`${id}-input`} rows={2} maxLength={2000} value={draft} placeholder={t.stub}
              readOnly={pending?.key === key} aria-describedby={capability.demo || !capability.connected ? `${id}-preview` : undefined}
              onChange={(event) => updateDraft(event.target.value)} onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); event.currentTarget.form?.requestSubmit();
              }}
              className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-[1rem] outline-none placeholder:text-zinc-600 dark:placeholder:text-zinc-400" />
            {capability.attachments && <AttachmentPicker onSelect={attachment.select} disabled={Boolean(pending) || attachment.current?.status === "uploading"} />}
            <button type="submit" disabled={!capability.connected || !draft.trim() || Boolean(pending) || attachmentPending} aria-label={t.send} className="grid size-11 shrink-0 place-items-center rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="size-5" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>
            </button>
          </form>
        </div>
      </dialog>
    </>
  );
}

function ChatIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="size-4" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.5-3.5A7.5 7.5 0 1 1 20 11.5Z" /></svg>;
}