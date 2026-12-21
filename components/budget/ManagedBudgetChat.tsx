"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { stitchFonts } from "@/app/stitch-fonts";
import { useLocale } from "@/lib/locale";
import type { ManagedTurnFailure } from "@/lib/managed-chat";
import { managedNavigationTarget } from "@/lib/managed-navigation";
import { useBudgetStore } from "@/lib/store";
import { useSyncStore, type BudgetScope } from "@/lib/sync-status";
import { AssistantReplyText } from "./AssistantReplyText";
import styles from "./ManagedBudgetChat.module.css";

const endpoint = "/api/managed-chat";
const limits = { file: 2_500_000, total: 3_500_000, count: 3 };
type Chat = { id: string; title: string };
type Turn = { id: string; message: string; files: { name: string }[]; state: "pending" | "completed" | "failed" | "superseded";
  canRevise?: boolean; revising?: boolean; failure?: ManagedTurnFailure | null;
  reply: { message: string; budgetId?: string; openBudgetId?: string; version?: number; writeStatus?: "applied" | "conflict" | "rejected" } | null };
type Draft = { message: string; files: File[] };
const blank: Draft = { message: "", files: [] };
const iconPaths = {
  sparkle: "M9 3l1.8 4.7L15.5 9.5l-4.7 1.8L9 16l-1.8-4.7-4.7-1.8 4.7-1.8L9 3ZM18 3v4m-2-2h4m-2 9v6m-3-3h6",
  new: "M12 5v14M5 12h14",
  conversations: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  minimize: "M6 12h12",
  attach: "M16 7v9a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v9a1 1 0 0 1-2 0V7",
  send: "M12 19V5m-6 6 6-6 6 6",
};
function ChatIcon({ name }: { name: keyof typeof iconPaths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="size-[18px] shrink-0">
    <path d={iconPaths[name]} />
  </svg>;
}
const copy = {
  es: { assistant: "Agente", close: "Plegar agente", fresh: "Nuevo chat", recent: "Conversaciones", empty: "Todavía no hay conversaciones.", input: "Mensaje para el agente", send: "Enviar", upload: "Adjuntar archivos", remove: "Quitar", intro: "¿Qué quieres presupuestar?", hint: "Puedes pedir un presupuesto completo o un cambio en el que tienes abierto.", working: "El agente está trabajando…", failed: "No se pudo completar ese encargo. No se guardaron cambios.", saved: "Versión guardada", view: "Abrir presupuesto", conflict: "El presupuesto cambió entretanto. No sobrescribí nada.", rejected: "El cambio no se guardó.", error: "No se pudo confirmar el envío. El mensaje se conservó; revisa el chat antes de reenviarlo.", limit: "Hay demasiados encargos en curso o se alcanzó el límite. Inténtalo más tarde.", size: "Puedes adjuntar hasta 3 archivos de 2,5 MB cada uno (3,5 MB en total).", type: "Elige PDF, Excel (.xlsx) o fotos JPEG/PNG.", expired: "La sesión ya no está disponible. Inicia un chat nuevo.", connection: "No se pudo consultar el avance. Se volverá a intentar." },
  en: { assistant: "Agente", close: "Minimize agent", fresh: "New chat", recent: "Conversations", empty: "No conversations yet.", input: "Message to the agent", send: "Send", upload: "Attach files", remove: "Remove", intro: "What would you like to quote?", hint: "Ask for a complete quote or a change to the open budget.", working: "The agent is working…", failed: "The job could not finish. No changes were saved.", saved: "Saved version", view: "Open budget", conflict: "The budget changed while I was working. I did not overwrite it.", rejected: "The change was not saved.", error: "The submission could not be confirmed. Your message is kept; check the chat before resending.", limit: "Too many jobs are running or the limit was reached. Try again later.", size: "Attach up to 3 files: 2.5 MB per file and 3.5 MB total.", type: "Choose PDF, Excel (.xlsx), or JPEG/PNG photos.", expired: "The session is no longer available. Start a new chat.", connection: "Could not check progress. Retrying." },
};

const attachmentsBetaCopy = {
  es: { hint: "Beta de adjuntos: solo archivos ficticios o sin datos de clientes.", newChat: "Para adjuntar archivos, inicia un chat nuevo." },
  en: { hint: "Attachment beta: use only fictitious files or files without client data.", newChat: "Start a new chat to attach files." },
};
const attachmentsDisabledCopy = {
  es: "No se admiten adjuntos en este piloto. Quita el archivo para enviar solo el texto.",
  en: "This pilot does not accept attachments. Remove the file to send just the text.",
};

const scopeCopy = {
  es: "Puedo ayudarte a preparar o revisar presupuestos, pero no a escribir ni ejecutar programas para ti.",
  en: "I can help prepare or review budgets, but I cannot write or run programs for you.",
};

const revisionConflictCopy = {
  es: "El encargo cambió antes de recibir el mensaje. Revísalo y vuelve a enviarlo si procede.",
  en: "The job changed before receiving this message. Check it and send again if needed.",
};

const failureCopy = {
  es: {
    dispatch_failed: "No se pudo iniciar el encargo en el modelo.",
    model_failed: "El modelo falló antes de terminar el encargo.",
    cancelled: "El encargo se interrumpió antes de terminar.",
    incomplete: "El modelo no entregó un resultado final válido.",
    action_required: "El modelo no pudo seguir con la información disponible.",
    session_expired: "La sesión del modelo venció antes de terminar.",
    timed_out: "El encargo agotó su tiempo sin entregar un resultado final.",
    budget_changed: "El presupuesto cambió antes de enviar la nueva instrucción.",
    unchanged: "No se guardó ningún cambio de este encargo.",
    retry: "Puedes volver a enviar la solicitud.",
    newChat: "Inicia un chat nuevo para volver a enviar la solicitud.",
    reattach: "Si vuelves a intentarlo en un chat nuevo, adjunta de nuevo los archivos.",
  },
  en: {
    dispatch_failed: "The job could not start in the model.", model_failed: "The model failed before finishing the job.",
    cancelled: "The job was interrupted before it finished.", incomplete: "The model did not deliver a valid final result.",
    action_required: "The model could not finish with the information available.", session_expired: "The model session expired before it finished.",
    timed_out: "The job ran out of time without producing a final result.", budget_changed: "The budget changed before the new instruction could be sent.", unchanged: "No changes from this job were saved.",
    retry: "You can send the request again.", newChat: "Start a new chat to send the request again.",
    reattach: "If you retry in a new chat, attach the files again.",
  },
};

export function ManagedBudgetChat() {
  const scope = useSyncStore((state) => state.budgetScope);
  return scope ? <Session key={`${scope.accountId}:${scope.userId}`} scope={scope} /> : null;
}

function Session({ scope }: { scope: BudgetScope }) {
  const locale = useLocale();
  const t = copy[locale];
  const failures = failureCopy[locale];
  const pathname = usePathname();
  const router = useRouter();
  const match = /^\/budgets\/([^/]+)$/.exec(pathname);
  let budgetId: string | null = null;
  try { if (match) budgetId = decodeURIComponent(match[1]); } catch { /* Invalid routes are not eligible. */ }
  const eligible = pathname === "/" || budgetId !== null || /^\/account(?:\/|$)/.test(pathname);
  const activeName = useBudgetStore((state) => budgetId ? state.budgets[budgetId]?.name : undefined);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const conversationToggle = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const reported = useRef(new Set<string>());
  const requests = useRef(new Set<string>());
  const navigation = useRef<{ id: string; chat: string; from: string } | null>(null);
  const [available, setAvailable] = useState(false);
  const [attachmentsEnabled, setAttachmentsEnabled] = useState(false);
  const [attachmentsNewChatOnly, setAttachmentsNewChatOnly] = useState(false);
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<Chat[]>([]);
  const [showConversations, setShowConversations] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [threads, setThreads] = useState<Record<string, Turn[]>>({});
  const [sending, setSending] = useState<Partial<Record<string, Turn>>>({});
  const [notices, setNotices] = useState<Partial<Record<string, keyof typeof copy.es | "revision_conflict" | "outside_scope" | "attachments_disabled" | "attachments_new_chat">>>({});
  const [offlineChat, setOfflineChat] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const draft = selected ? drafts[selected] ?? blank : blank;
  const turns = selected ? threads[selected] ?? [] : [];
  const submitted = selected ? sending[selected] : undefined;
  const pending = turns.find((turn) => turn.state === "pending");
  const working = Boolean(submitted || pending);
  const canAttach = attachmentsEnabled && (!attachmentsNewChatOnly || (!turns.length && !chats.some((chat) => chat.id === selected)));
  const replaceTurnId = !submitted && pending?.canRevise && !draft.files.length ? pending.id : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const headers = { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
    void fetch(endpoint, { headers, cache: "no-store", signal: controller.signal }).then(async (result) => {
      if (!result.ok) return;
      const data = await result.json() as { chats: Chat[]; attachments?: boolean; attachmentsNewChatOnly?: boolean };
      if (controller.signal.aborted) return;
      setChats(data.chats);
      setAttachmentsEnabled(data.attachments === true);
      setAttachmentsNewChatOnly(data.attachmentsNewChatOnly === true);
      setSelected((value) => value ?? data.chats[0]?.id ?? crypto.randomUUID());
      setAvailable(true);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [scope]);

  useEffect(() => {
    if (!selected || !open || !eligible) return;
    const chat = selected;
    const controller = new AbortController();
    let next: ReturnType<typeof setTimeout>;
    const headers = { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
    async function read() {
      try {
        const response = await fetch(`${endpoint}?chat=${chat}`, { headers, cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]) });
        if (!response.ok && response.status !== 404) throw new Error("Unavailable");
        const history = response.ok ? (await response.json() as { turns: Turn[] }).turns : [];
        if (controller.signal.aborted) return;
        setOfflineChat((value) => value === chat ? null : value);
        setThreads((value) => ({ ...value, [chat]: history }));
        for (const turn of history) {
          if (turn.reply?.budgetId && turn.reply.version && !reported.current.has(turn.id)) {
            reported.current.add(turn.id);
            useSyncStore.getState().reportSavedBudget({ ...scope, id: turn.reply.budgetId, version: turn.reply.version });
          }
        }
        if (history.some((turn) => turn.state === "pending")) next = setTimeout(read, 2600);
      } catch {
        if (!controller.signal.aborted) { setOfflineChat(chat); next = setTimeout(read, 5000); }
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(next); };
  }, [selected, open, eligible, scope, revision]);

  useEffect(() => { if (!eligible && dialog.current?.open) dialog.current.close(); }, [eligible]);
  const lastTurn = turns.at(-1);
  const lastId = lastTurn?.id;
  const lastState = lastTurn?.state;
  const sendingId = submitted?.id;
  useEffect(() => { if (open && log.current) log.current.scrollTop = log.current.scrollHeight; }, [open, selected, lastId, lastState, sendingId]);
  useEffect(() => {
    const request = navigation.current;
    if (!request) return;
    // Never replay historical results or interrupt a different screen/conversation.
    if (!open || selected !== request.chat || pathname !== request.from) { navigation.current = null; return; }
    if (lastTurn?.id !== request.id || lastTurn.state === "pending") return;
    navigation.current = null;
    if (lastTurn.state !== "completed") return;
    const target = managedNavigationTarget(lastTurn.reply);
    const focused = document.activeElement;
    const editing = focused?.matches("input,textarea,[contenteditable=true]") && focused.closest("[data-budget-editor]");
    const sync = useSyncStore.getState();
    if (target && target !== pathname && document.visibilityState === "visible" && !editing && sync.status === "synced" &&
      sync.budgetScope?.userId === scope.userId && sync.budgetScope.accountId === scope.accountId) router.push(target);
  }, [lastTurn, open, pathname, router, scope, selected]);

  function updateDraft(patch: Partial<Draft>) {
    if (selected) setDrafts((value) => ({ ...value, [selected]: { ...(value[selected] ?? blank), ...patch } }));
  }

  function chooseFiles(incoming: File[]) {
    if (!selected || !incoming.length) return;
    const files = [...draft.files, ...incoming];
    const issue = files.length > limits.count || files.some((file) => file.size > limits.file) || files.reduce((sum, file) => sum + file.size, 0) > limits.total
      ? "size" : files.some((file) => !/\.(pdf|xlsx|jpe?g|png)$/i.test(file.name)) ? "type" : null;
    if (issue) { setNotices((value) => ({ ...value, [selected]: issue })); return; }
    updateDraft({ files });
    setNotices((value) => ({ ...value, [selected]: undefined }));
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const chat = selected;
    const message = draft.message.trim();
    if (!chat || !message || (working && !replaceTurnId) || requests.current.has(chat)) return;
    const requestId = crypto.randomUUID();
    requests.current.add(chat);
    navigation.current = { id: requestId, chat, from: pathname };
    setNotices((value) => ({ ...value, [chat]: undefined }));
    const newTurn: Turn = { id: requestId, message, files: draft.files, state: "pending", reply: null, revising: Boolean(replaceTurnId) };
    setSending((value) => ({ ...value, [chat]: newTurn }));
    setDrafts((value) => ({ ...value, [chat]: blank }));
    const body = new FormData();
    body.set("chatId", chat); body.set("turnId", requestId); body.set("message", message); body.set("locale", locale);
    if (budgetId) body.set("budgetId", budgetId);
    if (replaceTurnId) body.set("replaceTurnId", replaceTurnId);
    for (const file of draft.files) body.append("files", file);
    try {
      const response = await fetch(endpoint, { method: "POST", body, signal: AbortSignal.timeout(80_000),
        headers: { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId } });
      if (!response.ok) {
        const { status } = await response.json() as { status?: string };
        if (status === "attachments_disabled") setAttachmentsEnabled(false);
        const issue = status === "attachments_disabled" || status === "attachments_new_chat" ? status : status === "outside_scope" ? "outside_scope" : status === "revision_conflict" ? "revision_conflict" : status === "expired" ? "expired" : status === "too_large" ? "size" : status === "unsupported" ? "type" :
          status === "limited" || status === "busy" ? "limit" : "error";
        setNotices((value) => ({ ...value, [chat]: issue }));
        setDrafts((value) => value[chat] === blank ? { ...value, [chat]: draft } : value);
      } else {
        setChats((value) => value.some((entry) => entry.id === chat) ? value : [{ id: chat, title: message.slice(0, 90) }, ...value].slice(0, 30));
        setThreads((value) => (value[chat] ?? []).some((row) => row.id === requestId) ? value : {
          ...value, [chat]: [...(value[chat] ?? []).map((row): Turn => row.id === replaceTurnId && row.state === "pending" ?
            { ...row, state: "superseded", canRevise: false } : row), newTurn],
        });
      }
    } catch {
      setNotices((value) => ({ ...value, [chat]: "error" }));
      setDrafts((value) => value[chat] === blank ? { ...value, [chat]: draft } : value);
    } finally {
      requests.current.delete(chat);
      setSending((value) => ({ ...value, [chat]: undefined }));
      setRevision((value) => value + 1);
    }
  }

  if (!available) return null;
  const display = submitted && !turns.some((turn) => turn.id === submitted.id) ? [...turns, submitted] : turns;
  const notice = selected ? notices[selected] : undefined;
  return <>
    {eligible && !open && <button ref={launcher} type="button" aria-haspopup="dialog" aria-controls={id}
      onClick={() => { dialog.current?.show(); setOpen(true); composer.current?.focus(); }}
      className={`${stitchFonts} ${styles.launcher} z-40 flex min-h-11 items-center gap-2 rounded-full px-6 text-sm font-medium shadow-lg`}>
      <ChatIcon name="sparkle" />{t.assistant}
      {submitted && <span className={styles.activityDot} aria-hidden="true" />}
    </button>}
    <dialog ref={dialog} id={id} aria-labelledby={`${id}-title`} onClose={() => { setOpen(false); setShowConversations(false); requestAnimationFrame(() => launcher.current?.focus()); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (!showConversations) { dialog.current?.close(); return; }
        event.preventDefault();
        setShowConversations(false);
        conversationToggle.current?.focus();
      }}
      className={`${stitchFonts} ${styles.panel} z-50 flex-col overscroll-contain shadow-xl open:flex`}>
      <header className={`${styles.header} shrink-0 px-3 py-1`}>
        <div className="flex items-center">
          <h2 id={`${id}-title`} className="mr-auto flex items-center gap-2 pl-1 text-base font-semibold"><ChatIcon name="sparkle" />{t.assistant}</h2>
          <button type="button" className={styles.headerButton} aria-label={t.fresh} title={t.fresh}
            onClick={() => { setSelected(crypto.randomUUID()); setShowConversations(false); composer.current?.focus(); }}><ChatIcon name="new" /></button>
          <button ref={conversationToggle} type="button" className={styles.headerButton} aria-label={t.recent} title={t.recent}
            aria-expanded={showConversations} aria-controls={`${id}-conversations`} onClick={() => setShowConversations((visible) => !visible)}><ChatIcon name="conversations" /></button>
          <button type="button" className={styles.headerButton} aria-label={t.close} title={t.close} onClick={() => dialog.current?.close()}>
            <ChatIcon name="minimize" />
          </button>
        </div>
        <section id={`${id}-conversations`} hidden={!showConversations} aria-labelledby={`${id}-conversations-title`} className={`${styles.history} mb-2 p-1 text-sm`}>
          <h3 id={`${id}-conversations-title`} className="px-2 pt-1 pb-1 font-semibold">{t.recent}</h3>
          {chats.length === 0 ? <p className="px-2 pb-2">{t.empty}</p> :
            <ul className={`${styles.historyList} overflow-auto overscroll-contain`}>
              {chats.map((chat) => <li key={chat.id}><button type="button" aria-current={chat.id === selected ? "true" : undefined}
                className={`${styles.historyRow} block min-h-11 w-full px-2 py-1 text-left [overflow-wrap:anywhere] aria-[current=true]:font-medium`}
                onClick={() => { setSelected(chat.id); setShowConversations(false); conversationToggle.current?.focus(); }}>{chat.title}</button></li>)}
            </ul>}
        </section>
      </header>
      {activeName && <p className={`${styles.context} shrink-0 truncate px-4 pt-4`}>{locale === "es" ? "Presupuesto abierto" : "Open budget"}: {activeName}</p>}
      <div ref={log} className={`min-h-16 flex-1 space-y-3 overflow-auto overscroll-contain px-4 pb-4 ${activeName ? "pt-3" : "pt-4"}`} aria-label={t.recent}>
        {!display.length && <div><p className="text-base font-semibold">{t.intro}</p><p className={`${styles.muted} mt-2`}>{t.hint}</p></div>}
        {display.map((turn) => {
          const destination = managedNavigationTarget(turn.reply);
          return <div key={turn.id} className="space-y-3">
          <div className={`${styles.userMessage} ml-auto w-fit max-w-[88%] space-y-2 p-3`}>
            {turn.files.length > 0 && <p className={`${styles.sentFiles} flex items-start gap-1 px-2 py-1 text-xs [overflow-wrap:anywhere]`}>
              <ChatIcon name="attach" /><span className="min-w-0">{turn.files.map((file) => file.name).join(" · ")}</span>
            </p>}
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{turn.message}</p>
          </div>
          {turn.reply && <div className={`${styles.agentMessage} w-fit max-w-[92%] p-3`}>
            <AssistantReplyText message={turn.reply.message} />
            {turn.reply.writeStatus === "conflict" && <p>{t.conflict}</p>}
            {turn.reply.writeStatus === "rejected" && <p>{t.rejected}</p>}
            {destination && <p className="mt-1 font-medium">{turn.reply.version ? `${t.saved} ${turn.reply.version}. ` : ""}<Link href={destination} className="inline-flex min-h-9 items-center underline underline-offset-4">{t.view}</Link></p>}
          </div>}
          {turn.state === "failed" && <div className={`${styles.error} space-y-1`}>
            {turn.failure ? <>
              <p className="font-medium">{failures[turn.failure]} {failures.unchanged}</p>
              <p>{["session_expired", "action_required", "timed_out", "dispatch_failed", "budget_changed"].includes(turn.failure) ? failures.newChat : failures.retry}
                {turn.files.length > 0 && ` ${failures.reattach}`}</p>
            </> : <p>{t.failed}</p>}
          </div>}
        </div>;
        })}
      </div>
      <div className={`${styles.footer} shrink-0 px-3 py-2`}>
        <div role="status">
          {open && working && <p className={`${styles.muted} mb-2 flex items-center gap-2 text-xs`}>
            <span className="motion-safe:animate-pulse"><ChatIcon name="sparkle" /></span>
            {t.working}
          </p>}
          {!working && lastState === "failed" && <span className="sr-only">{lastTurn?.failure ? `${failures[lastTurn.failure]} ${failures.unchanged}` : t.failed}</span>}
        </div>
        {(notice || offlineChat === selected) && <p id={`${id}-notice`} role="alert" className={`${styles.error} mb-2`}>{notice === "attachments_disabled" ? attachmentsDisabledCopy[locale] : notice === "attachments_new_chat" ? attachmentsBetaCopy[locale].newChat : notice === "outside_scope" ? scopeCopy[locale] : notice === "revision_conflict" ? revisionConflictCopy[locale] : notice ? t[notice] : t.connection}</p>}
        <form onSubmit={(event) => void send(event)} className="space-y-2">
          {canAttach && attachmentsNewChatOnly && <p id={`${id}-attachments-hint`} className={`${styles.muted} text-xs`}>{attachmentsBetaCopy[locale].hint}</p>}
          {draft.files.length > 0 && <ul className="flex flex-wrap gap-1" aria-label={t.upload}>{draft.files.map((file, index) => <li key={`${file.name}:${index}`} className="min-w-0 max-w-full">
            <button type="button" aria-label={`${t.remove} ${file.name}`} onClick={() => updateDraft({ files: draft.files.filter((_, n) => n !== index) })}
              className={`${styles.fileChip} flex min-h-8 max-w-full items-center gap-1 px-2 text-xs`}><span className="truncate">{file.name}</span><span aria-hidden="true">×</span></button></li>)}</ul>}
          <div className="flex items-center gap-1">
            {canAttach && <label title={t.upload} className={`${styles.attach} grid size-11 shrink-0 place-items-center`}>
              <span className="sr-only">{t.upload}</span><input type="file" className="sr-only" disabled={working} aria-describedby={attachmentsNewChatOnly ? `${id}-attachments-hint` : undefined} multiple accept=".pdf,.xlsx,.jpg,.jpeg,.png"
                onChange={(event) => { chooseFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
              <ChatIcon name="attach" />
            </label>}
            <label className="sr-only" htmlFor={`${id}-input`}>{t.input}</label>
            <textarea id={`${id}-input`} ref={composer} value={draft.message} rows={2} maxLength={2000} placeholder={t.input}
              aria-invalid={notice === "outside_scope"} aria-describedby={notice === "outside_scope" ? `${id}-notice` : undefined}
              onChange={(event) => {
                updateDraft({ message: event.target.value });
                if (notice === "outside_scope" && selected) setNotices((value) => ({ ...value, [selected]: undefined }));
              }} onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); event.currentTarget.form?.requestSubmit();
              }} className={`${styles.input} min-w-0 flex-1 resize-none px-3 py-1`} />
            <button type="submit" aria-label={t.send} title={t.send} disabled={(working && !replaceTurnId) || !draft.message.trim()}
              className={`${styles.send} grid size-11 shrink-0 place-items-center rounded-full`}><span><ChatIcon name="send" /></span></button>
          </div>
        </form>
      </div>
    </dialog>
  </>;
}
