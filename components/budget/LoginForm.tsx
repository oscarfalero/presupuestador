"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { getBrowserClient } from "@/lib/supabase";
import { useStrings } from "@/lib/locale";
import styles from "./BudgetEntry.module.css";

function toMessage(code: string, t: ReturnType<typeof useStrings>): string {
  if (code.includes("Email not confirmed")) return t["auth.errorUnconfirmed"];
  if (code.includes("Invalid login credentials")) return t["auth.errorInvalid"];
  if (code.includes("fetch") || code.includes("network") || code.includes("Failed")) {
    return t["auth.errorNetwork"];
  }
  return t["auth.errorInvalid"];
}

/** Closed-beta sign-in: no public registration, accounts enter by invite. */
export function LoginForm() {
  const t = useStrings();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const client = getBrowserClient();
    if (busy) return;
    if (!client) {
      setError(t["auth.localOnly"]);
      return;
    }
    setBusy(true);
    setError(null);
    const { error: signInError } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (signInError) {
      setError(toMessage(signInError.message, t));
      setBusy(false);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className={styles.card} aria-labelledby="sign-in-heading">
      <header className={styles.heading}>
        <h1 id="sign-in-heading">{t["auth.title"]}</h1>
        <p>{t["auth.closedBeta"]}</p>
      </header>
      <label className={styles.field}>
        <span>{t["auth.email"]}</span>
        <input
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className={styles.field}>
        <span>{t["auth.password"]}</span>
        <input
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className={styles.primary}
      >
        {busy ? t["auth.signingIn"] : t["auth.submit"]}
      </button>
    </form>
  );
}
