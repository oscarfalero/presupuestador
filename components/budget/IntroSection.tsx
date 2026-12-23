"use client";

import { useEditorBudget } from "./editor-budget-store";
import { useStrings } from "@/lib/locale";
import { InlineText } from "./inline-fields";
import styles from "./BudgetEditor.module.css";

/** Free-text presentation shown unlabeled in the exports. */
export function IntroSection({ intro }: { intro: string }) {
  const setMeta = useEditorBudget((s) => s.setMeta);
  const t = useStrings();

  return (
    <div className={styles.documentSubsection}>
      <h3>{t["editor.presentation"]}</h3>
      <InlineText
        value={intro}
        onCommit={(intro) => setMeta({ intro })}
        ariaLabel={t["section.intro"]}
        placeholder={t["section.introPh"]}
        multiline
        navId="meta:intro"
        className={styles.documentField}
      />
    </div>
  );
}
