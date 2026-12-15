"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { getStrings, type Locale, type StringKey } from "./i18n";

function browserLocale(): Locale {
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("en")) {
    return "en";
  }
  return "es";
}

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

export const useLocaleStore = create<LocaleState>()(
  persist(
    (set) => ({ locale: "es", setLocale: (locale) => set({ locale }) }),
    {
      name: "presupuestador-locale",
      skipHydration: true,
      merge(persisted, current) {
        const saved = (persisted as { locale?: unknown } | undefined)?.locale;
        return { ...current, locale: saved === "es" || saved === "en" ? saved : browserLocale() };
      },
    },
  ),
);

/** Current UI locale (reactive: re-renders on language switch). */
export function useLocale(): Locale {
  return useLocaleStore((s) => s.locale);
}

/** Typed UI dictionary for the current locale. */
export function useStrings(): Record<StringKey, string> {
  return getStrings(useLocaleStore((s) => s.locale));
}
