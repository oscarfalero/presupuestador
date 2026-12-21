"use client";

import type { ReactNode } from "react";
import { useStrings } from "@/lib/locale";
import { isCloudEnabled } from "@/lib/supabase";
import { useSyncStore } from "@/lib/sync-status";

/** Do not render a hydrated snapshot before the cloud session owns it. */
export function CloudBudgetGate({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const ready = useSyncStore((state) => state.budgetReady);
  const status = useSyncStore((state) => state.status);
  const t = useStrings();
  if (!isCloudEnabled() || ready) return children;
  if (fallback) return fallback;
  return (
    <div className="mx-auto w-full max-w-5xl space-y-2 px-4 py-8 text-sm text-zinc-600 dark:text-zinc-300">
      <p role="status">{status === "error" ? t["sync.loadError"] : t["loading.editor"]}</p>
      {status === "error" && <button className="min-h-8 underline" type="button" onClick={() => window.location.reload()}>{t["sync.retry"]}</button>}
    </div>
  );
}