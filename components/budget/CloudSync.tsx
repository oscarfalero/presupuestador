"use client";

import { useEffect, useState } from "react";
import { getBrowserClient } from "@/lib/supabase";
import { useSyncStore } from "@/lib/sync-status";
import { fetchBudgetPage, type BudgetBootPage } from "@/lib/versioned-sync";
import { LegacyCloudSync } from "./LegacyCloudSync";
import { VersionedCloudSync } from "./VersionedCloudSync";

interface Selection {
  page: BudgetBootPage;
  isCurrent: () => boolean;
}

export function CloudSync() {
  const [selection, setSelection] = useState<Selection | null>(null);

  useEffect(() => {
    const client = getBrowserClient();
    if (!client) return;
    const { setBudgetReady, setBudgetScope, setStatus } = useSyncStore.getState();
    let generation = 0;
    let activeUser: string | null = null;
    let stopped = false;

    function selectSession(userId: string | null) {
      if (stopped || userId === activeUser) return;
      activeUser = userId;
      const marker = ++generation;
      const isCurrent = () => !stopped && marker === generation;
      setBudgetReady(false);
      setBudgetScope(null);
      setSelection(null);
      if (!userId) return;
      setStatus("loading");
      void fetchBudgetPage().then((page) => {
        if (!isCurrent()) return;
        if (page.userId !== userId) throw new Error("Account changed while loading");
        if (page.mode === "versioned") setBudgetScope({ userId: page.userId, accountId: page.accountId });
        setSelection({ page, isCurrent });
      }).catch(() => { if (isCurrent()) setStatus("error"); });
    }

    // INITIAL_SESSION is fired by Supabase, including on an already signed-in page load.
    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      selectSession(session?.user.id ?? null);
    });
    return () => {
      stopped = true;
      setBudgetReady(false);
      setBudgetScope(null);
      subscription.unsubscribe();
    };
  }, []);

  if (!selection) return null;
  const { page, isCurrent } = selection;
  return page.mode === "legacy" ? (
    <LegacyCloudSync key={page.userId} expectedUserId={page.userId} isCurrent={isCurrent} />
  ) : (
    <VersionedCloudSync key={page.userId} initial={page} isCurrent={isCurrent} />
  );
}