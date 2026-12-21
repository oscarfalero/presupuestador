"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { emptyCompany, useCompanyStore } from "@/lib/company";
import { useBudgetStore } from "@/lib/store";
import { clearLocalCache } from "@/lib/cloud";
import { getBrowserClient, isCloudEnabled, sessionEmail } from "@/lib/supabase";
import { useStrings } from "@/lib/locale";
import type { SyncStatus } from "@/lib/sync-status";
import { useAppliedTheme } from "@/components/ThemeToggle";
import styles from "./BudgetWorkspace.module.css";
import editorStyles from "./BudgetEditor.module.css";

function UserIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
    </svg>
  );
}

function SlidersIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h13M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="19" cy="18" r="2" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
    </svg>
  );
}

/**
 * Round profile button (company initial, generic silhouette when empty)
 * with an account dropdown: Account, Preferences and an in-place theme
 * toggle. Future home of multi-account switching.
 */
function LogoutIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  );
}

export function AccountMenu({ workspace = false, placement = "workspace", sidebarStatus }: {
  workspace?: boolean;
  placement?: "workspace" | "header";
  sidebarStatus?: { status: SyncStatus; label: string };
}) {
  const name = useCompanyStore((s) => s.profile.name).trim();
  const t = useStrings();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const { dark, toggle } = useAppliedTheme();
  const [open, setOpen] = useState(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  // Read fresh on every open (cached session, no round-trip): the menu
  // outlives logins, so a mount-time snapshot would go stale (issue #53).
  const refreshEmail = async () => {
    try {
      const client = getBrowserClient();
      const { data } = (await client?.auth.getSession()) ?? {};
      setAccountEmail(sessionEmail(data?.session));
    } catch {
      setAccountEmail(null);
    }
  };

  const toggleOpen = () => {
    if (!open) void refreshEmail();
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (!workspace || rootRef.current?.contains(document.activeElement))) {
        setOpen(false);
        if (workspace) triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, workspace]);

  const initial = name.charAt(0).toUpperCase();
  const menuLabel = t["account.menu"];
  const itemCls =
    "flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800 max-md:min-h-11";

  return (
    <div ref={rootRef} className="relative" onBlur={workspace ? (event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    } : undefined}>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        aria-haspopup={workspace ? undefined : "menu"}
        aria-controls={workspace && open ? panelId : undefined}
        aria-label={sidebarStatus && name ? `${name} · ${menuLabel}` : menuLabel}
        title={sidebarStatus ? undefined : menuLabel}
        className={workspace ? (placement === "header" ? editorStyles.accountTrigger : styles.accountTrigger) : "flex size-9 cursor-pointer items-center justify-center rounded-full border border-zinc-300 bg-zinc-100 text-sm font-semibold text-zinc-700 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 max-md:size-11"}
      >
        {sidebarStatus ? (
          <>
            <span className={styles.accountAvatar} aria-hidden="true">{initial || <UserIcon />}</span>
            <span className={styles.identity}>
              <span className={styles.identityName} title={name || undefined}>{name || t["account.title"]}</span>
              <span className={styles.identityStatus} data-status={sidebarStatus.status} aria-hidden="true">
                <span className={styles.dot} /> <span>{sidebarStatus.label}</span>
              </span>
            </span>
          </>
        ) : initial || <UserIcon />}
      </button>
      {open ? (
        <div
          id={panelId}
          role={workspace ? undefined : "menu"}
          className={`absolute z-50 w-56 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 ${workspace ? (placement === "header" ? editorStyles.accountPanel : styles.accountPanel) : "right-0 mt-2 max-md:right-auto max-md:left-0 max-md:max-w-[calc(100vw-2rem)]"}`}
        >
          {accountEmail ? (
            <>
              <div
                className="truncate px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400"
                title={accountEmail}
              >
                {accountEmail}
              </div>
              <div className="my-1 border-t border-zinc-200 dark:border-zinc-700" />
            </>
          ) : null}
          <Link role={workspace ? undefined : "menuitem"} href="/account" onClick={() => setOpen(false)} className={itemCls}>
            <UserIcon />
            {t["account.title"]}
          </Link>
          <Link role={workspace ? undefined : "menuitem"} href="/account/preferences" onClick={() => setOpen(false)} className={itemCls}>
            <SlidersIcon />
            {t["account.preferences"]}
          </Link>
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-700" />
          <button
            role={workspace ? undefined : "menuitem"}
            type="button"
            onClick={() => {
              toggle();
              setOpen(false);
              if (workspace) triggerRef.current?.focus();
            }}
            className={itemCls}
          >
            {dark ? <SunIcon /> : <MoonIcon />}
            {dark ? t["theme.light"] : t["theme.dark"]}
          </button>
          {isCloudEnabled() ? (
            <>
              <div className="my-1 border-t border-zinc-200 dark:border-zinc-700" />
              <button
                role={workspace ? undefined : "menuitem"}
                type="button"
                disabled={signingOut}
                onClick={async () => {
                  const client = getBrowserClient();
                  if (!client) return;
                  setSigningOut(true);
                  await client.auth.signOut();
                  // Drop the account's cache: the next login re-pulls
                  // from the cloud, never pushing stale residue.
                  useBudgetStore.setState({ budgets: {}, order: [], activeId: null });
                  useCompanyStore.setState({ profile: emptyCompany() });
                  clearLocalCache();
                  setOpen(false);
                  router.replace("/login");
                }}
                className={itemCls}
              >
                <LogoutIcon />
                {signingOut ? t["auth.signingOut"] : t["auth.logout"]}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
