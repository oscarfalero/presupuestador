"use client";

import { useEffect } from "react";
import { useLocaleStore } from "@/lib/locale";

export function LocaleHydrator() {
  useEffect(() => {
    const unsubscribe = useLocaleStore.subscribe(({ locale }) => { document.documentElement.lang = locale; });
    void useLocaleStore.persist?.rehydrate();
    return unsubscribe;
  }, []);
  return null;
}
