"use client";

import { useEffect, useState } from "react";
import type { DeletedSnapshot } from "@/lib/store";
import { useEditorBudget } from "./editor-budget-store";
import { fmt } from "@/lib/i18n";
import { useStrings } from "@/lib/locale";
import styles from "./BudgetFeedback.module.css";

const UNDO_SECONDS = 5;

/**
 * Timed undo toast for item/chapter deletes. Auto-dismisses after
 * UNDO_SECONDS; Ctrl/Cmd+Z (outside text fields) also undoes.
 */
export function UndoToast() {
  const lastDeleted = useEditorBudget((s) => s.lastDeleted);
  if (!lastDeleted) return null;
  // Keyed by deletion time so the countdown restarts on every delete.
  return <ToastBody key={lastDeleted.at} snapshot={lastDeleted} />;
}

function ToastBody({ snapshot }: { snapshot: DeletedSnapshot }) {
  const undoDelete = useEditorBudget((s) => s.undoDelete);
  const dismissDelete = useEditorBudget((s) => s.dismissDelete);
  const t = useStrings();
  const [secondsLeft, setSecondsLeft] = useState(UNDO_SECONDS);

  useEffect(() => {
    const timeout = setTimeout(dismissDelete, UNDO_SECONDS * 1000);
    const interval = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "z" &&
        target &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) &&
        !target.isContentEditable
      ) {
        e.preventDefault();
        undoDelete();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(timeout);
      clearInterval(interval);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dismissDelete, undoDelete]);

  const label =
    snapshot.kind === "item"
      ? fmt(t["undo.itemDeleted"], { n: snapshot.item.title })
      : `${fmt(t["undo.chapterDeleted"], { n: snapshot.chapter.title })}${
          snapshot.items.length > 0 ? ` ${fmt(t["undo.withItems"], { n: snapshot.items.length })}` : ""
        }`;

  return (
    <div
      className={styles.toast}
    >
      <span role="status" className={styles.message}>{label}</span>
      <button
        type="button"
        onClick={() => undoDelete()}
        className={styles.undo}
      >
        {t["undo.action"]} ({fmt(t["undo.seconds"], { n: secondsLeft })})
      </button>
      <button
        type="button"
        onClick={() => dismissDelete()}
        aria-label={t["undo.dismiss"]}
        className={styles.dismiss}
      >
        ✕
      </button>
    </div>
  );
}
