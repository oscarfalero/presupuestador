"use client";

import { useId, useState } from "react";
import styles from "./AccountPage.module.css";
import { getBrowserClient } from "@/lib/supabase";
import { useStrings } from "@/lib/locale";

/** Password set/change for invited accounts (closed beta has no signup). */
export function PasswordForm() {
  const t = useStrings();
  const id = useId();
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const client = getBrowserClient();
    if (!client) return;
    setBusy(true);
    setNotice(null);
    const { error } = await client.auth.updateUser({ password });
    setBusy(false);
    if (error) {
      setNotice({ ok: false, text: t["auth.passwordError"] });
      return;
    }
    setPassword("");
    setNotice({ ok: true, text: t["auth.passwordSaved"] });
  }

  return (
    <section className={styles.panel}>
      <header className={styles.panelHeader}>
        <h2 id={`${id}-heading`}>{t["auth.setPassword"]}</h2>
      </header>
      <form onSubmit={onSubmit} method="post" aria-labelledby={`${id}-heading`} className={`${styles.fields} ${styles.passwordFields}`}>
        <div className={styles.field}>
          <label htmlFor={id}>{t["auth.newPassword"]}</label>
          <input
            id={id}
            name="password"
            type="password"
            required
            minLength={6}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={`${id}-hint`}
          />
        </div>
        <button type="submit" disabled={busy || password.length < 6} className={styles.primary}>
          {t["auth.setPassword"]}
        </button>
        <p id={`${id}-hint`} className={`${styles.wide} ${styles.hint}`}>{t["account.passwordHint"]}</p>
        {notice && (
          <p role={notice.ok ? "status" : "alert"} className={`${styles.wide} ${notice.ok ? styles.success : styles.error}`}>
            {notice.text}
          </p>
        )}
      </form>
    </section>
  );
}
