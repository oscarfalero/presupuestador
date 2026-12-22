"use client";

import Link from "next/link";
import { LocaleToggle } from "@/components/LocaleToggle";
import { useAppliedTheme } from "@/components/ThemeToggle";
import { useStrings } from "@/lib/locale";
import { isCloudEnabled } from "@/lib/supabase";
import { BudgetingSettingsBlock } from "./BudgetingSettingsBlock";
import { CompanyBlock } from "./CompanyBlock";
import { PasswordForm } from "./PasswordForm";
import { SettingsIcon } from "./SettingsFields";
import styles from "./AccountPage.module.css";

export type AccountSection = "account" | "preferences";

export function AccountPage({ section }: { section: AccountSection }) {
  const t = useStrings();
  const { dark, toggle } = useAppliedTheme();
  const themeLabel = t[dark ? "theme.light" : "theme.dark"];
  const items = [
    { section: "account", href: "/account", label: t["account.title"] },
    { section: "preferences", href: "/account/preferences", label: t["account.preferences"] },
  ] as const;
  const preferences = section === "preferences";

  return (
    <div className={styles.page}>
      <header className={styles.topbar}>
        <div className={styles.topbarInner}>
          <Link href="/" className={styles.back}><SettingsIcon name="back" /> {t["budgets.title"]}</Link>
          <button type="button" className={styles.themeToggle} onClick={toggle} aria-label={themeLabel} title={themeLabel}>
            <SettingsIcon name={dark ? "sun" : "moon"} />
          </button>
        </div>
      </header>
      <div className={styles.canvas}>
        <nav className={styles.navigation} aria-label={t["account.navigation"]}>
          {items.map((item) => (
            <Link key={item.section} href={item.href} aria-current={item.section === section ? "page" : undefined}>
              <SettingsIcon name={item.section} /> {item.label}
            </Link>
          ))}
        </nav>
        <div className={styles.content}>
          <div className={styles.intro}>
            <h1>{t[preferences ? "account.preferences" : "account.title"]}</h1>
            <p>{t[preferences ? "account.preferencesDescription" : "account.description"]}</p>
            <p className={styles.hint}>{t["account.autosave"]}</p>
          </div>
          {preferences ? <BudgetingSettingsBlock /> : (
            <>
              <CompanyBlock />
              <section className={`${styles.panel} ${styles.inlinePanel}`}>
                <div>
                  <h2>{t["locale.label"]}</h2>
                  <p>{t["account.languageDescription"]}</p>
                </div>
                <LocaleToggle className={styles.locale} />
              </section>
              {isCloudEnabled() ? <PasswordForm /> : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
