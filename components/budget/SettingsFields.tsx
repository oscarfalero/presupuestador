"use client";

import { useId, useState, type KeyboardEvent } from "react";
import styles from "./AccountPage.module.css";

const paths = {
  back: "m12 19-7-7 7-7M5 12h14",
  account: "M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  preferences: "M4 6h6m4 0h6M4 12h10m4 0h2M4 18h3m4 0h9M10 3v6m4 0v6m-7 0v6",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z",
  image: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm-1 12 4-4 4 4 4-5 4 4M9 8h.01",
};

export function SettingsIcon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

/** Retains the settings' commit-on-blur behavior without swapping the focused control. */
export function SettingsField({ label, value, onCommit, placeholder, rows, type = "text", autoComplete, wide }: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  rows?: number;
  type?: "text" | "email" | "tel" | "url";
  autoComplete?: string;
  wide?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape" && draft !== null) {
      event.stopPropagation();
      setDraft(null);
    } else if (event.key === "Enter" && !rows) {
      event.preventDefault();
      commit();
    }
  }

  function commit() {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  }

  return (
    <div className={`${styles.field}${wide ? ` ${styles.wide}` : ""}`}>
      <label htmlFor={id}>{label}</label>
      {rows ? (
        <textarea id={id} rows={rows} value={draft ?? value} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={onKeyDown} />
      ) : (
        <input id={id} type={type} autoComplete={autoComplete} value={draft ?? value} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={onKeyDown} />
      )}
    </div>
  );
}
