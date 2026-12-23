"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import type { Budget, BudgetItem } from "@/lib/budget-types";
import { missingDocTexts } from "@/lib/calc";
import { formatDateTime } from "@/lib/format";
import { useEditorBudget } from "./editor-budget-store";
import { useLocale, useStrings } from "@/lib/locale";
import { InlineText } from "./inline-fields";
import { AccountMenu } from "./AccountMenu";
import { SyncBadge } from "./SyncBadge";
import styles from "./BudgetEditor.module.css";

type ExportKind = "excel" | "pdf";

export interface DraftHeader {
  label: string;
  locked: boolean;
  action: ReactNode;
  feedback: ReactNode;
  onLeave: (event: { preventDefault(): void }) => void;
}

interface EditorHeaderProps {
  draft?: DraftHeader;
  budget: Budget;
  unpriced: BudgetItem[];
  exporting: ExportKind | null;
  exportError: boolean;
  onExport: (kind: ExportKind) => void;
}

function HeaderIcon({ kind }: { kind: "back" | "download" | "chevron" | "warning" }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {kind === "back" ? <path d="m12 5-7 7 7 7M5 12h14" /> : null}
      {kind === "download" ? <path d="M12 4v11m-4-4 4 4 4-4M5 16v4h14v-4" /> : null}
      {kind === "chevron" ? <path d="m7 10 5 5 5-5" /> : null}
      {kind === "warning" ? <path d="M12 3 2 21h20L12 3Zm0 7v4m0 3h.01" /> : null}
    </svg>
  );
}

function focusField(navId: string) {
  const target = document.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(navId)}"]`);
  if (!target) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduce ? "instant" : "smooth", block: "center" });
  target.focus({ preventScroll: true });
}

export function EditorHeader({ budget, unpriced, draft, exporting, exportError, onExport }: EditorHeaderProps) {
  const setMeta = useEditorBudget((s) => s.setMeta);
  const t = useStrings();
  const locale = useLocale();
  const missingTexts = missingDocTexts(budget);
  const [exportOpen, setExportOpen] = useState(false);
  const exportRegion = useRef<HTMLDivElement>(null);
  const exportTrigger = useRef<HTMLButtonElement>(null);
  const exportId = useId();

  useEffect(() => {
    if (!exportOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!exportRegion.current?.contains(event.target as Node)) setExportOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [exportOpen]);

  return (
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <div className={styles.context}>
          <div className={styles.breadcrumb}>
            <Link href="/" onNavigate={draft?.onLeave} className={styles.back}><HeaderIcon kind="back" />{t["budgets.title"]}</Link>
            <span className={styles.separator} aria-hidden="true">/</span>
            <h1 className={styles.title} aria-label={budget.name}>
              {draft?.locked ? budget.name : <InlineText
                value={budget.name}
                onCommit={(name) => setMeta({ name })}
                ariaLabel={t["budget.name"]}
                required
                navId="meta:name"
              />}
            </h1>
            {draft ? <span className={styles.syncStatus}>{draft.label}</span> : <SyncBadge />}
          </div>
          {unpriced.length || missingTexts.length ? (
            <div className={styles.warnings}>
              {unpriced.length ? (
                <button type="button" disabled={draft?.locked} className={styles.warning} title={t["unpriced.scrollHint"]} onClick={() => {
                  const first = unpriced[0];
                  focusField(`item:${first.id}:${first.quantity === 0 ? "qty" : "price"}`);
                }}>
                  <HeaderIcon kind="warning" />
                  {unpriced.length} {t[unpriced.length === 1 ? "unpriced.pill.one" : "unpriced.pill.other"]}
                </button>
              ) : null}
              {missingTexts.length ? (
                <button type="button" disabled={draft?.locked} className={styles.warning} title={t["doctexts.scrollHint"]} onClick={() => focusField(`meta:${missingTexts[0]}`)}>
                  <HeaderIcon kind="warning" />
                  {missingTexts.map((field) => t[`section.${field}`]).join(", ")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className={styles.headerActions}>
          {!draft && budget.updatedAt ? <span className={styles.edited}>{t["meta.lastModified"]}: {formatDateTime(budget.updatedAt, locale)}</span> : null}
          {draft ? draft.action : <div
            className={styles.export}
            ref={exportRegion}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExportOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && exportOpen) {
                event.stopPropagation();
                setExportOpen(false);
                exportTrigger.current?.focus();
              }
            }}
          >
            <button type="button" ref={exportTrigger} className={styles.primary} aria-expanded={exportOpen} aria-controls={exportId} aria-disabled={exporting ? true : undefined}
              onClick={() => { if (!exporting) setExportOpen((shown) => !shown); }}>
              <HeaderIcon kind="download" />
              {exporting ? t[exporting === "pdf" ? "header.preparingPdf" : "header.preparing"] : t["header.export"]}
              <HeaderIcon kind="chevron" />
            </button>
            <div id={exportId} className={styles.exportOptions} hidden={!exportOpen}>
              {(["pdf", "excel"] as const).map((kind) => (
                <button key={kind} type="button" onClick={() => {
                  setExportOpen(false);
                  exportTrigger.current?.focus();
                  onExport(kind);
                }}>{t[kind === "pdf" ? "header.exportPdf" : "header.exportExcel"]}</button>
              ))}
            </div>
          </div>}
          <AccountMenu placement="header" onNavigate={draft?.onLeave} />
        </div>
        {draft?.feedback}
        {exportError ? <p className={styles.exportError} role="alert">{t["header.exportError"]}</p> : null}
      </div>
    </header>
  );
}
