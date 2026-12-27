"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { stitchFonts } from "@/app/stitch-fonts";
import { uid } from "@/lib/budget-types";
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
type ChatList = { chats: Chat[]; attachments?: boolean; attachmentsNewChatOnly?: boolean };
type Draft = { message: string; files: File[] };
const blank: Draft = { message: "", files: [] };
const iconPaths = {
  sparkle: "M9 3l1.8 4.7L15.5 9.5l-4.7 1.8L9 16l-1.8-4.7-4.7-1.8 4.7-1.8L9 3ZM18 3v4m-2-2h4m-2 9v6m-3-3h6",
  new: "M12 5v14M5 12h14",
  conversations: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  minimize: "M6 12h12",
  attach: "M16 7v9a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v9a1 1 0 0 1-2 0V7",
  document: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Zm0 0v5h5M8 12h8m-8 4h6",
  remove: "m7 7 10 10M17 7 7 17",
  latest: "M12 5v14m-5-5 5 5 5-5",
  send: "M12 19V5m-6 6 6-6 6 6",
};
function ChatIcon({ name }: { name: keyof typeof iconPaths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="size-[18px] shrink-0">
    <path d={iconPaths[name]} />
  </svg>;
}
function WorkingSparkles({ size }: { size: number }) {
  return (
    <picture className="shrink-0">
      <source media="(prefers-reduced-motion: no-preference)" type="image/webp" srcSet="/noto-emoji/sparkles-animated.webp" />
      <Image src="/noto-emoji/sparkles-static.png" alt="" width={size} height={size} unoptimized />
    </picture>
  );
}

const copy = {
  es: { assistant: "Agente", close: "Plegar agente", fresh: "Nuevo chat", recent: "Conversaciones", empty: "Todavía no hay conversaciones.", input: "Mensaje para el agente", send: "Enviar", upload: "Adjuntar archivos", remove: "Quitar", intro: "¿Qué quieres presupuestar?", hint: "Puedes pedir un presupuesto completo o un cambio en el que tienes abierto.", working: "Trabajando…", failed: "No se pudo completar ese encargo. No se guardaron cambios.", saved: "Versión guardada", view: "Abrir presupuesto", conflict: "El presupuesto cambió entretanto. No sobrescribí nada.", rejected: "El cambio no se guardó.", error: "No se pudo confirmar el envío. El mensaje se conservó; revisa el chat antes de reenviarlo.", limit: "Hay demasiados encargos en curso o se alcanzó el límite. Inténtalo más tarde.", size: "Puedes adjuntar hasta 3 archivos de 2,5 MB cada uno (3,5 MB en total).", type: "Elige PDF, Excel (.xlsx) o fotos JPEG/PNG.", expired: "La sesión ya no está disponible. Inicia un chat nuevo.", connection: "No se pudo consultar el avance. Se volverá a intentar." },
  en: { assistant: "Agente", close: "Minimize agent", fresh: "New chat", recent: "Conversations", empty: "No conversations yet.", input: "Message to the agent", send: "Send", upload: "Attach files", remove: "Remove", intro: "What would you like to quote?", hint: "Ask for a complete quote or a change to the open budget.", working: "Working…", failed: "The job could not finish. No changes were saved.", saved: "Saved version", view: "Open budget", conflict: "The budget changed while I was working. I did not overwrite it.", rejected: "The change was not saved.", error: "The submission could not be confirmed. Your message is kept; check the chat before resending.", limit: "Too many jobs are running or the limit was reached. Try again later.", size: "Attach up to 3 files: 2.5 MB per file and 3.5 MB total.", type: "Choose PDF, Excel (.xlsx), or JPEG/PNG photos.", expired: "The session is no longer available. Start a new chat.", connection: "Could not check progress. Retrying." },
};

const panelCopy = {
  es: {
    context: "Presupuesto abierto", transcript: "Mensajes", you: "Tú", loading: "Cargando conversación…",
    prompt: "Pregunta o pide un cambio…", latest: "Ir al último mensaje",
    editTitle: "¿Qué quieres revisar?", editHint: "Pregunta por una partida o describe qué quieres cambiar en este presupuesto.",
  },
  en: {
    context: "Open budget", transcript: "Messages", you: "You", loading: "Loading conversation…",
    prompt: "Ask a question or request a change…", latest: "Go to latest message",
    editTitle: "What would you like to review?", editHint: "Ask about a line item or describe what you want to change in this budget.",
  },
};

const attachmentsBetaCopy = {
  es: "Para adjuntar archivos, inicia un chat nuevo.",
  en: "Start a new chat to attach files.",
};
const attachmentDevHint = {
  es: "Usa solo archivos ficticios. Prueba «Actualiza este presupuesto con la memoria» o «Crea un presupuesto nuevo».",
  en: "Use fictional files only. Try ‘Update this budget using the file’ or ‘Create a new budget’.",
};
const attachmentsDisabledCopy = {
  es: "No se admiten adjuntos en este piloto. Quita el archivo para enviar solo el texto.",
  en: "This pilot does not accept attachments. Remove the file to send just the text.",
};

const targetCopy = {
  es: "No pude identificar un único presupuesto. Abre el correcto en el listado o escribe su nombre exacto entre comillas.",
  en: "I could not identify a single budget. Open it from the list or put its exact name in quotes.",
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
  const [access, setAccess] = useState<{ list: ChatList; controller: AbortController } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const headers = { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId };
    void fetch(endpoint, { headers, cache: "no-store", signal: controller.signal }).then(async (result) => {
      if (!result.ok || result.redirected) return;
      const list = await result.json() as ChatList;
      if (!controller.signal.aborted) setAccess({ list, controller });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [scope.userId, scope.accountId]);

  const onAccessLost = useCallback(() => setAccess(null), []);
  return access ? <ChatSession scope={scope} list={access.list} controller={access.controller} onAccessLost={onAccessLost} /> : null;
}

function accessLost(response: Response, status?: string) {
  return response.redirected || response.status === 401 || status === "disabled";
}

// A timed-out POST may still insert the turn after a successful history read.
const TURN_LOOKUP_WINDOW = 45_000;

function ChatPoller({ chat, requestId, lookUntil, scope: { userId, accountId }, session, onAccessLost, onHistory }: {
  chat: string;
  requestId?: string;
  lookUntil?: number;
  scope: BudgetScope;
  session: AbortSignal;
  onAccessLost: () => void;
  onHistory: (chat: string, requestId: string | undefined, history: Turn[] | null, looking: boolean) => void;
}) {
  useEffect(() => {
    const controller = new AbortController();
    const lifetime = AbortSignal.any([controller.signal, session]);
    const headers = { "X-Budget-User": userId, "X-Budget-Account": accountId };
    let next: ReturnType<typeof setTimeout>;
    async function read() {
      if (lifetime.aborted) return;
      try {
        const response = await fetch(`${endpoint}?${new URLSearchParams({ chat })}`, { headers, cache: "no-store",
          signal: AbortSignal.any([lifetime, AbortSignal.timeout(25_000)]) });
        const status = response.status === 404 ? (await response.json() as { status?: string }).status : undefined;
        if (lifetime.aborted) return;
        // Unlike POST, a GET 403 can only come from the access gate.
        if (response.status === 403 || accessLost(response, status)) { onAccessLost(); return; }
        if (!response.ok && response.status !== 404) throw new Error("Unavailable");
        const history = response.ok ? (await response.json() as { turns: Turn[] }).turns : [];
        if (lifetime.aborted) return;
        const looking = Boolean(lookUntil && Date.now() < lookUntil && !history.some((turn) => turn.id === requestId));
        onHistory(chat, requestId, history, looking);
        if (looking || history.some((turn) => turn.state === "pending")) next = setTimeout(read, 2600);
      } catch {
        if (!lifetime.aborted) {
          onHistory(chat, requestId, null, Boolean(lookUntil && Date.now() < lookUntil));
          next = setTimeout(read, 5000);
        }
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(next); };
  }, [chat, requestId, lookUntil, userId, accountId, session, onAccessLost, onHistory]);
  return null;
}

function ChatSession({ scope, list, controller, onAccessLost }: {
  scope: BudgetScope; list: ChatList; controller: AbortController; onAccessLost: () => void;
}) {
  const locale = useLocale();
  const t = copy[locale];
  const ui = panelCopy[locale];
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
  const followLatest = useRef(true);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const reported = useRef(new Set<string>());
  const requests = useRef(new Map<string, { id: string; posting: boolean; draft?: Draft }>());
  const navigation = useRef<{ id: string; chat: string; from: string } | null>(null);
  const [attachmentsEnabled, setAttachmentsEnabled] = useState(list.attachments === true);
  const attachmentsNewChatOnly = list.attachmentsNewChatOnly === true;
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState(list.chats);
  const [showConversations, setShowConversations] = useState(false);
  const [selected, setSelected] = useState(() => list.chats[0]?.id ?? uid());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [threads, setThreads] = useState<Record<string, Turn[]>>({});
  const [sending, setSending] = useState<Partial<Record<string, Turn>>>({});
  const [notices, setNotices] = useState<Partial<Record<string, keyof typeof copy.es | "revision_conflict" | "outside_scope" | "attachments_disabled" | "attachments_new_chat" | "budget_target_required">>>({});
  const [offlineChats, setOfflineChats] = useState<ReadonlySet<string>>(() => new Set());
  const [checks, setChecks] = useState<Record<string, { id: string; needed: boolean; lookUntil?: number }>>({});
  const draft = drafts[selected] ?? blank;
  const turns = threads[selected] ?? [];
  const submitted = sending[selected];
  const pending = turns.find((turn) => turn.state === "pending");
  const workingTurnId = (submitted ?? pending)?.id;
  const working = workingTurnId !== undefined;
  const pendingChats = Object.keys(threads).filter((chat) => threads[chat].some((turn) => turn.state === "pending"));
  const checking = Boolean(checks[selected]?.needed && checks[selected]?.lookUntil);
  const launcherWorking = pendingChats.length > 0 || Object.values(sending).some(Boolean) ||
    Object.values(checks).some((check) => check.needed && check.lookUntil);
  const polledChats = new Set(pendingChats);
  for (const chat in checks) if (checks[chat].needed) polledChats.add(chat);
  if (open && eligible) polledChats.add(selected);
  const hasHistory = chats.some((chat) => chat.id === selected);
  const loadingHistory = hasHistory && !threads[selected];
  const canAttach = attachmentsEnabled && (!attachmentsNewChatOnly || (!turns.length && !hasHistory));
  const showAttachmentHint = process.env.NODE_ENV === "development" && canAttach && attachmentsNewChatOnly;
  const replaceTurnId = !submitted && pending?.canRevise && !draft.files.length ? pending.id : undefined;

  const revokeAccess = useCallback(() => {
    controller.abort();
    navigation.current = null;
    onAccessLost();
  }, [controller, onAccessLost]);

  const { userId, accountId } = scope;
  const receiveHistory = useCallback((chat: string, requestId: string | undefined, history: Turn[] | null, looking: boolean) => {
    const request = requests.current.get(chat);
    if (request?.posting || request?.id !== requestId) return;
    setOfflineChats((value) => {
      if (value.has(chat) === (history === null)) return value;
      const next = new Set(value);
      if (history) next.delete(chat);
      else next.add(chat);
      return next;
    });
    if (!looking) {
      setChecks((value) => value[chat]?.needed ? { ...value, [chat]: { ...value[chat], needed: false } } : value);
      if (navigation.current?.chat === chat && navigation.current.id === requestId && !history?.some((turn) => turn.id === requestId)) {
        navigation.current = null;
      }
    }
    if (!history) return;
    const received = request?.draft && history.find((turn) => turn.id === request.id);
    if (received && request?.draft) {
      const restored = request.draft;
      request.draft = undefined;
      setDrafts((value) => value[chat] === restored ? { ...value, [chat]: blank } : value);
      setNotices((value) => value[chat] === "error" ? { ...value, [chat]: undefined } : value);
      setChats((value) => value.some((entry) => entry.id === chat) ? value : [{ id: chat, title: received.message.slice(0, 90) }, ...value].slice(0, 30));
    }
    setThreads((value) => {
      const optimistic = looking && value[chat]?.find((turn) => turn.id === requestId && turn.state === "pending");
      return { ...value, [chat]: optimistic ? [...history, optimistic] : history };
    });
    for (const turn of history) {
      if (turn.reply?.budgetId && turn.reply.version && !reported.current.has(turn.id)) {
        reported.current.add(turn.id);
        useSyncStore.getState().reportSavedBudget({ userId, accountId, id: turn.reply.budgetId, version: turn.reply.version });
      }
    }
  }, [userId, accountId]);

  useEffect(() => { if (!eligible && dialog.current?.open) dialog.current.close(); }, [eligible]);
  const lastTurn = turns.at(-1);
  const lastId = lastTurn?.id;
  const lastState = lastTurn?.state;
  const sendingId = submitted?.id;
  useEffect(() => {
    if (open && followLatest.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, selected, lastId, lastState, sendingId]);
  useEffect(() => {
    const transcript = log.current;
    if (!open || !transcript) return;
    const observer = new ResizeObserver(() => {
      if (followLatest.current) transcript.scrollTop = transcript.scrollHeight;
    });
    observer.observe(transcript);
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    const request = navigation.current;
    if (!request) return;
    // Never replay historical results or interrupt a different screen/conversation.
    if (!open || !dialog.current?.open || selected !== request.chat || pathname !== request.from) { navigation.current = null; return; }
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

  function selectChat(chat: string) {
    if (chat !== selected) {
      navigation.current = null;
      followLatest.current = true;
      setAwayFromLatest(false);
      setSelected(chat);
    }
    setShowConversations(false);
  }

  function updateDraft(patch: Partial<Draft>) {
    setDrafts((value) => ({ ...value, [selected]: { ...(value[selected] ?? blank), ...patch } }));
  }

  function chooseFiles(incoming: File[]) {
    if (!incoming.length) return;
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
    if (controller.signal.aborted || !message || checking || (working && !replaceTurnId) || requests.current.get(chat)?.posting) return;
    const requestId = uid();
    followLatest.current = true;
    setAwayFromLatest(false);
    requests.current.set(chat, { id: requestId, posting: true });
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
    let lookForTurn = true;
    let restoredDraft = false;
    try {
      const response = await fetch(endpoint, { method: "POST", body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(80_000)]),
        headers: { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId } });
      if (controller.signal.aborted) return;
      if (response.redirected || response.status === 401) { revokeAccess(); return; }
      if (!response.ok) {
        lookForTurn = response.status >= 500;
        const { status } = await response.json() as { status?: string };
        if (controller.signal.aborted) return;
        if (accessLost(response, status)) { revokeAccess(); return; }
        if (status === "attachments_disabled") setAttachmentsEnabled(false);
        const issue = status === "attachments_disabled" || status === "attachments_new_chat" || status === "budget_target_required" ? status : status === "outside_scope" ? "outside_scope" : status === "revision_conflict" ? "revision_conflict" : status === "expired" ? "expired" : status === "too_large" ? "size" : status === "unsupported" ? "type" :
          status === "limited" || status === "busy" ? "limit" : "error";
        setNotices((value) => ({ ...value, [chat]: issue }));
        restoredDraft = true;
        setDrafts((value) => value[chat] === blank ? { ...value, [chat]: draft } : value);
      } else {
        setChats((value) => value.some((entry) => entry.id === chat) ? value : [{ id: chat, title: message.slice(0, 90) }, ...value].slice(0, 30));
        setThreads((value) => (value[chat] ?? []).some((row) => row.id === requestId) ? value : {
          ...value, [chat]: [...(value[chat] ?? []).map((row): Turn => row.id === replaceTurnId && row.state === "pending" ?
            { ...row, state: "superseded", canRevise: false } : row), newTurn],
        });
      }
    } catch {
      if (controller.signal.aborted) return;
      setNotices((value) => ({ ...value, [chat]: "error" }));
      restoredDraft = true;
      setDrafts((value) => value[chat] === blank ? { ...value, [chat]: draft } : value);
    } finally {
      if (!controller.signal.aborted) {
        requests.current.set(chat, { id: requestId, posting: false, draft: lookForTurn && restoredDraft ? draft : undefined });
        // Reconcile even an ambiguous POST failure, in its originating chat.
        setChecks((value) => ({ ...value, [chat]: { id: requestId, needed: true,
          lookUntil: lookForTurn ? Date.now() + TURN_LOOKUP_WINDOW : undefined } }));
        setSending((value) => ({ ...value, [chat]: undefined }));
      }
    }
  }

  const display = submitted && !turns.some((turn) => turn.id === submitted.id) ? [...turns, submitted] : turns;
  const notice = notices[selected];
  const offline = offlineChats.has(selected);
  return <>
    {/* Keep one reader per chat; a POST invalidates any older read for that chat only. */}
    {[...polledChats].filter((chat) => !sending[chat]).map((chat) =>
      <ChatPoller key={chat} chat={chat} requestId={checks[chat]?.id} lookUntil={checks[chat]?.lookUntil} scope={scope} session={controller.signal}
        onAccessLost={revokeAccess} onHistory={receiveHistory} />)}
    <dialog ref={dialog} id={id} aria-labelledby={`${id}-title`} onClose={() => {
      navigation.current = null;
      setOpen(false);
      setShowConversations(false);
      if (document.activeElement === document.body) launcher.current?.focus({ preventScroll: true });
    }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (!showConversations) { dialog.current?.close(); return; }
        event.preventDefault();
        setShowConversations(false);
        conversationToggle.current?.focus();
      }}
      className={`${stitchFonts} ${styles.panel} z-50 flex-col shadow-xl open:flex`}>
      <header className={`${styles.header} shrink-0`}>
        <div className={styles.headerBar}>
          <h2 id={`${id}-title`} className={styles.title}>
            {open && (working || checking) ? <WorkingSparkles size={18} /> : <ChatIcon name="sparkle" />}
            {t.assistant}
          </h2>
          <button type="button" className={styles.headerButton} aria-label={t.fresh} title={t.fresh}
            onClick={() => { selectChat(uid()); composer.current?.focus(); }}><ChatIcon name="new" /></button>
          <button ref={conversationToggle} type="button" className={styles.headerButton} aria-label={t.recent} title={t.recent}
            aria-expanded={showConversations} aria-controls={`${id}-conversations`} onClick={() => setShowConversations((visible) => !visible)}><ChatIcon name="conversations" /></button>
          <button type="button" className={styles.headerButton} aria-label={t.close} title={t.close} onClick={() => dialog.current?.close()}>
            <ChatIcon name="minimize" />
          </button>
        </div>
        <section id={`${id}-conversations`} hidden={!showConversations} aria-labelledby={`${id}-conversations-title`} className={`${styles.history} p-1 text-sm`}>
          <h3 id={`${id}-conversations-title`} className="px-2 pt-1 pb-1 font-semibold">{t.recent}</h3>
          {chats.length === 0 ? <p className="px-2 pb-2">{t.empty}</p> :
            <ul className={styles.historyList}>
              {chats.map((chat) => <li key={chat.id}><button type="button" aria-current={chat.id === selected ? "true" : undefined}
                className={`${styles.historyRow} block min-h-11 w-full px-2 py-1 text-left [overflow-wrap:anywhere] aria-[current=true]:font-medium`}
                onClick={() => { selectChat(chat.id); conversationToggle.current?.focus(); }}>{chat.title}</button></li>)}
            </ul>}
        </section>
      </header>
      {activeName && <p className={styles.context} title={activeName}>{ui.context}: <span>{activeName}</span></p>}
      <div className={styles.transcript}>
        <div ref={log} className={styles.log} role="region" tabIndex={0} aria-label={ui.transcript}
          onScroll={(event) => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            const nearBottom = scrollHeight - scrollTop - clientHeight <= 48;
            if (nearBottom !== followLatest.current) {
              followLatest.current = nearBottom;
              setAwayFromLatest(!nearBottom);
            }
          }}>
          {!display.length && (loadingHistory ? (
            <p role="status" className={styles.muted}>{offline ? null : ui.loading}</p>
          ) : (
            <div className={styles.empty}>
              <span className={styles.emptyIcon}><ChatIcon name="sparkle" /></span>
              <p className={styles.emptyTitle}>{activeName ? ui.editTitle : t.intro}</p>
              <p className={styles.muted}>{activeName ? ui.editHint : t.hint}</p>
            </div>
          ))}
          {display.map((turn) => {
            const destination = managedNavigationTarget(turn.reply);
            return <div key={turn.id} className="space-y-3">
              <div className={styles.userMessage}>
                <span className="sr-only">{ui.you}: </span>
                {turn.files.length > 0 && <ul aria-label={t.upload} className={styles.sentFiles}>
                  {turn.files.map((file, index) => <li key={`${file.name}:${index}`}>
                    <ChatIcon name="document" /><span>{file.name}</span>
                  </li>)}
                </ul>}
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{turn.message}</p>
              </div>
              {open && turn.id === workingTurnId && turn.state === "pending" && !turn.reply && (
                <p className={`${styles.agentMessage} ${styles.working}`}>
                  <WorkingSparkles size={20} />
                  {t.working}
                </p>
              )}
              {turn.reply && <div className={styles.agentMessage}>
                <span className="sr-only">{t.assistant}: </span>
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
        <div className="sr-only" role="status">
          {open && (working || checking) ? t.working : lastState === "failed" ? (lastTurn?.failure ? `${failures[lastTurn.failure]} ${failures.unchanged}` : t.failed) : null}
        </div>
        {awayFromLatest && <button type="button" className={styles.latest} aria-label={ui.latest} title={ui.latest}
          onClick={() => {
            log.current?.focus({ preventScroll: true });
            if (log.current) log.current.scrollTop = log.current.scrollHeight;
          }}><ChatIcon name="latest" /></button>}
      </div>
      <div className={styles.footer}>
        <form onSubmit={(event) => void send(event)} className={styles.composer}>
          <div className={styles.composerDetails}>
            {(notice || offline) && <p id={`${id}-notice`} role="alert" className={`${styles.error} mb-2`}>{notice === "attachments_disabled" ? attachmentsDisabledCopy[locale] : notice === "attachments_new_chat" ? attachmentsBetaCopy[locale] : notice === "budget_target_required" ? targetCopy[locale] : notice === "outside_scope" ? scopeCopy[locale] : notice === "revision_conflict" ? revisionConflictCopy[locale] : notice ? t[notice] : t.connection}</p>}
            {showAttachmentHint && <p id={`${id}-attachments-hint`} className={`${styles.muted} mb-2 text-xs`}>{attachmentDevHint[locale]}</p>}
            {draft.files.length > 0 && <ul className="mb-2 flex flex-wrap gap-1" aria-label={t.upload}>{draft.files.map((file, index) => <li key={`${file.name}:${index}`} className="min-w-0 max-w-full">
              <button type="button" aria-label={`${t.remove} ${file.name}`} onClick={() => updateDraft({ files: draft.files.filter((_, n) => n !== index) })}
                className={styles.fileChip}><ChatIcon name="document" /><span className="truncate">{file.name}</span><ChatIcon name="remove" /></button></li>)}</ul>}
          </div>
          <div className={styles.composerRow}>
            {canAttach && <label title={t.upload} className={`${styles.attach} grid size-11 shrink-0 place-items-center`}>
              <span className="sr-only">{t.upload}</span><input type="file" className="sr-only" disabled={working} aria-describedby={showAttachmentHint ? `${id}-attachments-hint` : undefined} multiple accept=".pdf,.xlsx,.jpg,.jpeg,.png"
                onChange={(event) => { chooseFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
              <ChatIcon name="attach" />
            </label>}
            <label className="sr-only" htmlFor={`${id}-input`}>{t.input}</label>
            <textarea id={`${id}-input`} ref={composer} value={draft.message} rows={2} maxLength={2000} placeholder={ui.prompt}
              aria-invalid={notice === "outside_scope"} aria-describedby={notice === "outside_scope" ? `${id}-notice` : undefined}
              onChange={(event) => {
                updateDraft({ message: event.target.value });
                if (notice === "outside_scope") setNotices((value) => ({ ...value, [selected]: undefined }));
              }} onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); event.currentTarget.form?.requestSubmit();
              }} className={`${styles.input} min-w-0 flex-1 resize-none px-3 py-1`} />
            <button type="submit" aria-label={t.send} title={t.send} disabled={checking || (working && !replaceTurnId) || !draft.message.trim()}
              className={`${styles.send} grid size-11 shrink-0 place-items-center rounded-full`}><span><ChatIcon name="send" /></span></button>
          </div>
        </form>
      </div>
    </dialog>
    {eligible && <button ref={launcher} type="button" aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
      aria-describedby={launcherWorking ? `${id}-launcher-status` : undefined}
      onClick={() => {
        const panel = dialog.current;
        if (!panel || panel.open) return;
        panel.show();
        panel.scrollTop = 0;
        composer.current?.focus({ preventScroll: true });
        setOpen(true);
      }}
      className={`${stitchFonts} ${styles.launcher} z-40 flex items-center gap-2 rounded-full px-6 text-sm font-medium shadow-lg`}>
      {launcherWorking ? <WorkingSparkles size={18} /> : <ChatIcon name="sparkle" />}{t.assistant}
    </button>}
    {eligible && launcherWorking && <span id={`${id}-launcher-status`} hidden>{t.working}</span>}
  </>;
}
