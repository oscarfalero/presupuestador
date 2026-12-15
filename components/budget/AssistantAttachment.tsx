"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { maxAttachmentBytes } from "@/lib/attachment-file";
import type { AttachmentEvidence } from "@/lib/attachment-evidence";
import { uid } from "@/lib/budget-types";
import { useLocale } from "@/lib/locale";
import type { BudgetScope } from "@/lib/sync-status";

const copy = {
  es: { add: "Adjuntar PDF o Excel", remove: "Quitar adjunto de la conversación", uploading: "Subiendo…", uploadingQueued: "En cola…",
    processing: "Leyendo el archivo…", complete: "Archivo listo · Consulta de solo lectura", too_large: "El archivo supera el límite de 2,5 MB.",
    unsupported: "Este archivo no se puede leer como PDF o Excel compatible.", no_text: "No se encontró texto ni valores. No se aplica OCR.",
    failed: "No se pudo procesar el archivo.", upload_error: "No se pudo cargar el archivo.", poll_error: "No se pudo actualizar su estado.",
    retry: "Reintentar", evidence: "Ver extracción", page: "Página", preview: "Se muestran las primeras 18 referencias.", formulas: "Fórmulas omitidas" },
  en: { add: "Attach PDF or Excel", remove: "Detach file from the conversation", uploading: "Uploading…", uploadingQueued: "Queued…",
    processing: "Reading the file…", complete: "File ready · Read-only questions", too_large: "This file exceeds the 2.5 MB limit.",
    unsupported: "This file could not be read as a supported PDF or Excel workbook.", no_text: "No text or values were found. OCR is not used.",
    failed: "The file could not be processed.", upload_error: "Could not upload the file.", poll_error: "Could not refresh the file status.",
    retry: "Try again", evidence: "View extraction", page: "Page", preview: "Showing the first 18 references.", formulas: "Skipped formulas" },
};

type Job = { id?: string; evidence?: AttachmentEvidence; status: string; errorCode?: string | null };
type Upload = Job & { key: string; requestId: string; file: File };
const inQueue = (status: string) => ["queued", "retry", "processing"].includes(status);
const scopeHeaders = (scope: BudgetScope) => ({ "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId });

export function useAssistantAttachment(scope: BudgetScope, key: string, visible: boolean) {
  const [upload, setUpload] = useState<Upload | null>(null);
  const uploadRequest = useRef<AbortController | null>(null);
  const current = upload?.key === key ? upload : null;
  useEffect(() => () => uploadRequest.current?.abort(), []);

  const update = useCallback((requestId: string, patch: Job) => {
    setUpload((current) => current?.requestId === requestId ? { ...current, ...patch } : current);
  }, []);
  async function send(entry: Upload) {
    uploadRequest.current?.abort();
    if (entry.file.size > maxAttachmentBytes) { setUpload({ ...entry, status: "too_large" }); return; }
    const controller = new AbortController();
    uploadRequest.current = controller;
    setUpload({ ...entry, status: "uploading" });
    try {
      const response = await fetch("/api/budget-attachments", { method: "POST", body: entry.file,
        headers: { ...scopeHeaders(scope), "Idempotency-Key": entry.requestId, "X-Attachment-Name": encodeURIComponent(entry.file.name) },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]) });
      const data = await response.json() as Job;
      if (!controller.signal.aborted) update(entry.requestId, response.ok && data.id ? data : { status: data.status === "unsupported" ? "unsupported" : "upload_error" });
    } catch { if (!controller.signal.aborted) update(entry.requestId, { status: "upload_error" }); }
  }

  const jobId = current?.id;
  const requestId = current?.requestId;
  const shouldPoll = Boolean(current && (inQueue(current.status) || (current.status === "completed" && !current.evidence)));
  useEffect(() => {
    if (!visible || !jobId || !requestId || !shouldPoll) return;
    const id = jobId, uploadId = requestId;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(`/api/budget-attachments?id=${encodeURIComponent(id)}&evidence=1`, { cache: "no-store",
          headers: scopeHeaders(scope), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        const data = await response.json() as Job;
        if (controller.signal.aborted) return;
        if (!response.ok || (data.status === "completed" && !data.evidence)) { update(uploadId, { status: "poll_error" }); return; }
        update(uploadId, data);
        if (inQueue(data.status)) timer = setTimeout(() => void poll(), 3000);
      } catch { if (!controller.signal.aborted) update(uploadId, { status: "poll_error" }); }
    }
    timer = setTimeout(() => void poll(), 1000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [scope, visible, jobId, requestId, shouldPoll, update]);

  return {
    current,
    select: (file: File) => void send({ key, file, requestId: uid(), status: "uploading" }),
    retry: () => { if (current?.status === "poll_error") update(current.requestId, { status: "queued" }); else if (current) void send(current); },
    remove: () => { uploadRequest.current?.abort(); setUpload(null); },
  };
}

export function AttachmentPicker({ onSelect, disabled }: { onSelect: (file: File) => void; disabled: boolean }) {
  const t = copy[useLocale()];
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} hidden type="file" accept=".pdf,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => {
      const file = event.currentTarget.files?.[0];
      if (file) onSelect(file);
      event.currentTarget.value = "";
    }} />
    <button type="button" disabled={disabled} onClick={() => input.current?.click()} aria-label={t.add} className="grid size-11 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-zinc-200 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-700">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="size-5" aria-hidden="true"><path d="m9 12 6-6a2.1 2.1 0 0 1 3 3l-8 8a3.5 3.5 0 0 1-5-5l8-8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  </>;
}

export function AttachmentStatus({ current, onRetry, onRemove }: { current: Upload; onRetry: () => void; onRemove: () => void }) {
  const t = copy[useLocale()];
  const message = current.status === "completed" ? t.complete : current.status === "uploading" ? t.uploading :
    current.status === "processing" ? t.processing : inQueue(current.status) ? t.uploadingQueued :
    current.status === "too_large" ? t.too_large : current.status === "unsupported" || current.errorCode === "unsupported" ? t.unsupported :
    current.errorCode === "no_text" ? t.no_text : current.status === "upload_error" ? t.upload_error :
    current.status === "poll_error" ? t.poll_error : t.failed;
  const evidence = current.evidence;
  const rows = evidence?.kind === "pdf" ? evidence.pages.map(({ page, text }) => ({ label: `${t.page} ${page}`, value: text })) :
    evidence?.cells.map(({ sheet, cell, value }) => ({ label: `${sheet}!${cell}`, value: String(value) }));
  return (
    <div className="mb-2 rounded-lg border border-zinc-200 px-2.5 py-1 text-xs dark:border-zinc-700">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1"><p className="truncate font-medium">{current.file.name}</p><p role="status" className="text-zinc-600 dark:text-zinc-300">{message}</p></div>
        <button type="button" onClick={onRemove} aria-label={t.remove} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="size-4" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" strokeLinecap="round" /></svg>
        </button>
      </div>
      {(current.status === "upload_error" || current.status === "poll_error") && <button type="button" onClick={onRetry} className="min-h-11 underline">{t.retry}</button>}
      {rows && <details className="border-t border-zinc-200 dark:border-zinc-700">
        <summary className="min-h-11 cursor-pointer py-3 underline underline-offset-2">{t.evidence}</summary>
        <dl className="max-h-36 space-y-2 overflow-auto overscroll-contain pb-2">
          {rows.slice(0, 18).map((row, i) => <div key={i}><dt className="font-medium">{row.label}</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.value}</dd></div>)}
        </dl>
        {rows.length > 18 && <p className="pb-2">{t.preview}</p>}
        {evidence?.kind === "xlsx" && evidence.skippedFormulas > 0 && <p className="pb-2">{t.formulas}: {evidence.skippedFormulas}</p>}
      </details>}
    </div>
  );
}