"use client";

import { useEffect, useRef, useState } from "react";
import { useCompanyStore } from "@/lib/company";
import { processLogoFile } from "@/lib/logo";
import { useLocale, useStrings } from "@/lib/locale";
import { SettingsField, SettingsIcon } from "./SettingsFields";
import styles from "./AccountPage.module.css";

export function CompanyBlock() {
  const profile = useCompanyStore((s) => s.profile);
  const updateProfile = useCompanyStore((s) => s.updateProfile);
  const setLogo = useCompanyStore((s) => s.setLogo);
  const clearLogo = useCompanyStore((s) => s.clearLogo);
  const t = useStrings();
  const locale = useLocale();
  const [logoError, setLogoError] = useState(false);
  const [logoProcessing, setLogoProcessing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const logoRequest = useRef(0);

  useEffect(() => () => { logoRequest.current += 1; }, []);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const request = ++logoRequest.current;
    setLogoError(false);
    setLogoProcessing(true);
    try {
      const { dataUrl, ext } = await processLogoFile(file);
      if (request === logoRequest.current) setLogo(dataUrl, ext);
    } catch {
      if (request === logoRequest.current) setLogoError(true);
    } finally {
      if (request === logoRequest.current) setLogoProcessing(false);
    }
  };

  return (
    <>
      <section className={styles.panel}>
        <header className={styles.panelHeader}>
          <h2>{t["company.title"]}</h2>
          <p>{t["company.description"]}</p>
        </header>
        <div className={styles.logoSection}>
          <div className={styles.logoPreview}>
            {profile.logoDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- user-provided local data URL
              <img src={profile.logoDataUrl} alt={t["company.logo"]} />
            ) : <SettingsIcon name="image" />}
          </div>
          <div className={styles.logoDetails}>
            <span className={styles.fieldLabel}>{t["company.logo"]}</span>
            <p>{t["company.logoFormats"]}</p>
            <p role="status">{logoProcessing ? (locale === "es" ? "Procesando el logo…" : "Processing logo…") : ""}</p>
          </div>
          <button type="button" className={styles.secondary} onClick={() => {
            if (profile.logoDataUrl) clearLogo();
            else fileRef.current?.click();
          }}>
            {t[profile.logoDataUrl ? "company.removeLogo" : "company.uploadLogo"]}
          </button>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg" hidden onChange={(event) => {
            void onFile(event.target.files?.[0]);
            event.target.value = "";
          }} />
          {logoError && <p role="alert" className={`${styles.error} ${styles.wide}`}>{t["company.logoError"]}</p>}
        </div>
        <div className={styles.fields}>
          <SettingsField label={t["company.name"]} value={profile.name} autoComplete="organization" onCommit={(name) => updateProfile({ name })} />
          <SettingsField label={t["company.taxId"]} value={profile.taxId} onCommit={(taxId) => updateProfile({ taxId })} />
          <SettingsField label={t["company.email"]} value={profile.email} type="email" autoComplete="email" onCommit={(email) => updateProfile({ email })} />
          <SettingsField label={t["company.phone"]} value={profile.phone} type="tel" autoComplete="tel" onCommit={(phone) => updateProfile({ phone })} />
          <SettingsField label={t["company.web"]} value={profile.web} type="url" autoComplete="url" onCommit={(web) => updateProfile({ web })} />
          <SettingsField label={t["company.address"]} value={profile.address} autoComplete="street-address" onCommit={(address) => updateProfile({ address })} />
        </div>
      </section>
      <section className={styles.panel}>
        <header className={styles.panelHeader}>
          <h2>{t["company.commercialDefaults"]}</h2>
          <p>{t["company.commercialDefaultsDescription"]}</p>
        </header>
        <div className={styles.fields}>
          <SettingsField label={t["company.terms"]} value={profile.terms ?? ""} placeholder={t["section.termsPh"]} rows={3} onCommit={(terms) => updateProfile({ terms })} />
          <SettingsField label={t["company.payment"]} value={profile.payment ?? ""} placeholder={t["section.paymentPh"]} rows={3} onCommit={(payment) => updateProfile({ payment })} />
        </div>
      </section>
    </>
  );
}
