"use client";

import Link from "next/link";
import { useStrings } from "@/lib/locale";
import styles from "@/components/budget/BudgetEntry.module.css";
import { stitchFonts } from "./stitch-fonts";

export default function NotFound() {
  const t = useStrings();

  return (
    <main className={`${stitchFonts} ${styles.page}`}>
      <section className={styles.card} aria-labelledby="not-found-heading">
        <header className={styles.heading}>
          <h1 id="not-found-heading">{t["page.notFound"]}</h1>
        </header>
        <Link href="/" className={styles.primary}>{t["budgets.backToList"]}</Link>
      </section>
    </main>
  );
}
