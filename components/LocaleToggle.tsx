"use client";

import { useEffect } from "react";
import { useLocaleStore, useStrings } from "@/lib/locale";
import type { Locale } from "@/lib/i18n";

/** ES/EN segmented toggle. Keeps <html lang> in sync. */
export function LocaleToggle({ className }: { className: string }) {
  const locale = useLocaleStore((s) => s.locale);
  const setLocale = useLocaleStore((s) => s.setLocale);
  const t = useStrings();

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const btn = (value: Locale, label: string) => (
    <button
      key={value}
      type="button"
      onClick={() => setLocale(value)}
      aria-pressed={locale === value}
      aria-label={`${t["locale.label"]}: ${label}`}
    >
      {label}
    </button>
  );

  return (
    <span
      role="group"
      aria-label={t["locale.label"]}
      className={className}
    >
      {btn("es", "ES")}
      {btn("en", "EN")}
    </span>
  );
}
