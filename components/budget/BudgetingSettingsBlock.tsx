"use client";

import { useCompanyStore } from "@/lib/company";
import { useStrings } from "@/lib/locale";
import { SettingsField } from "./SettingsFields";
import styles from "./AccountPage.module.css";

/** Company budgeting defaults are internal, never exported to client documents. */
export function BudgetingSettingsBlock() {
  const profile = useCompanyStore((s) => s.profile);
  const updateProfile = useCompanyStore((s) => s.updateProfile);
  const t = useStrings();

  return (
    <section className={styles.panel}>
      <header className={styles.panelHeader}>
        <h2>{t["settings.title"]}</h2>
        <p>{t["settings.description"]}</p>
      </header>
      <div className={styles.fields}>
        <SettingsField label={t["settings.hourlyRate"]} value={profile.hourlyRate ?? ""} placeholder={t["settings.hourlyRatePh"]} rows={2} wide onCommit={(hourlyRate) => updateProfile({ hourlyRate })} />
        <SettingsField label={t["settings.instructions"]} value={profile.instructions ?? ""} placeholder={t["settings.instructionsPh"]} rows={5} wide onCommit={(instructions) => updateProfile({ instructions })} />
      </div>
      <footer className={styles.panelFoot}>{t["settings.internal"]}</footer>
    </section>
  );
}
