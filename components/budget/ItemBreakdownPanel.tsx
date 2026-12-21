"use client";

import { breakdownTotal } from "@/lib/calc";
import { withProtocol } from "@/lib/urls";
import type { BudgetItem, ItemBreakdown, MaterialCost } from "@/lib/budget-types";
import { InlineNumber, InlineText } from "./inline-fields";
import { ArrowUpRightIcon, ConfirmButton, TrashIcon } from "./ConfirmButton";
import { fmt } from "@/lib/i18n";
import { useLocale, useStrings } from "@/lib/locale";
import { formatMoney, formatQty } from "@/lib/format";
import styles from "./BudgetChapters.module.css";

interface ItemBreakdownPanelProps {
  item: BudgetItem;
  onUpdateBreakdown: (itemId: string, patch: Partial<ItemBreakdown>) => void;
  onAddMaterial: (itemId: string) => void;
  onUpdateMaterial: (itemId: string, materialId: string, patch: Partial<MaterialCost>) => void;
  onRemoveMaterial: (itemId: string, materialId: string) => void;
  onSyncPrice: (itemId: string, price: number) => void;
}

/** Internal calculation for one unit of an item; never part of client exports. */
export function ItemBreakdownPanel({
  item,
  onUpdateBreakdown,
  onAddMaterial,
  onUpdateMaterial,
  onRemoveMaterial,
  onSyncPrice,
}: ItemBreakdownPanelProps) {
  const breakdown = item.breakdown;
  const t = useStrings();
  const locale = useLocale();
  const es = locale === "es";
  const headingId = `breakdown-title-${item.id}`;
  const total = breakdown ? breakdownTotal(breakdown) : 0;
  const diff = Math.round((total - item.price) * 100) / 100;
  const matches = Math.abs(diff) < 0.005;

  return (
    <section className={styles.breakdown} aria-labelledby={headingId}>
      <header className={styles.breakdownHeader}>
        <h4 id={headingId} className={styles.breakdownTitle}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M2.5 2.5h11v11h-11zM5.5 11V8m2.5 3V6m2.5 5V5" />
          </svg>
          {t["breakdown.title"]} ({es ? "por" : "per"} 1 {item.um})
        </h4>
        <p>{es ? "Solo visible en editor" : "Only visible in the editor"}</p>
      </header>

      {!breakdown ? (
        <div>
          <p className={styles.description}>{t["breakdown.empty"]}</p>
          <button type="button" className={styles.textButton} onClick={() => onUpdateBreakdown(item.id, {})}>
            {t["breakdown.add"]}
          </button>
        </div>
      ) : (
        <>
          <div className={styles.breakdownGroup}>
            <div className={styles.groupHeader}>
              <h5 className={styles.label}>{es ? "Materiales" : "Materials"}</h5>
              <button type="button" onClick={() => onAddMaterial(item.id)} className={styles.textButton}>
                {t["breakdown.addMaterial"]}
              </button>
            </div>
            {breakdown.materials.map((m) => {
              const url = (m.sourceUrl ?? "").trim();
              return (
                <div key={m.id} className={`${styles.costCard} ${styles.material}`}>
                  <div className={styles.materialName}>
                    <span className={styles.label}>{t["breakdown.material"]}</span>
                    <InlineText
                      value={m.description}
                      onCommit={(description) => onUpdateMaterial(item.id, m.id, { description })}
                      ariaLabel={`${t["breakdown.matDesc"]} ${item.code}`}
                      placeholder={t["breakdown.materialDesc"]}
                      navId={`item:${item.id}:mat:${m.id}:desc`}
                    />
                  </div>
                  <div className={styles.mono}>
                    <span className={styles.label}>{t["breakdown.qty"]}</span>
                    <InlineNumber
                      value={m.quantity}
                      onCommit={(quantity) => onUpdateMaterial(item.id, m.id, { quantity })}
                      ariaLabel={`${t["breakdown.matQty"]} ${item.code}`}
                      format={(n) => formatQty(n, locale)}
                      navId={`item:${item.id}:mat:${m.id}:qty`}
                    />
                  </div>
                  <div className={styles.mono}>
                    <span className={styles.label}>{t["breakdown.price"]}</span>
                    <InlineNumber
                      value={m.price}
                      onCommit={(price) => onUpdateMaterial(item.id, m.id, { price })}
                      ariaLabel={`${t["breakdown.matPrice"]} ${item.code}`}
                      format={(n) => formatMoney(n, locale)}
                      navId={`item:${item.id}:mat:${m.id}:price`}
                    />
                  </div>
                  <div className={styles.materialSource}>
                    <span className={styles.label}>{t["breakdown.source"]}</span>
                    <InlineText
                      value={m.sourceLabel ?? ""}
                      onCommit={(sourceLabel) => onUpdateMaterial(item.id, m.id, { sourceLabel })}
                      ariaLabel={`${t["breakdown.srcLabel"]} ${item.code}`}
                      placeholder={t["breakdown.sourceLabel"]}
                      navId={`item:${item.id}:mat:${m.id}:srclabel`}
                    />
                    <div className={styles.sourceLink}>
                      <InlineText
                        value={m.sourceUrl ?? ""}
                        onCommit={(sourceUrl) => onUpdateMaterial(item.id, m.id, { sourceUrl })}
                        ariaLabel={`${t["breakdown.srcUrl"]} ${item.code}`}
                        placeholder={t["breakdown.sourceUrl"]}
                        navId={`item:${item.id}:mat:${m.id}:srcurl`}
                        title={url || undefined}
                        className={styles.sourceUrl}
                      />
                      {url ? (
                        <ConfirmButton
                          label={<ArrowUpRightIcon />}
                          confirmLabel={t["breakdown.visitConfirm"]}
                          href={withProtocol(url)}
                          ariaLabel={`${t["breakdown.visit"]}: ${m.sourceLabel || url}`}
                          confirmAriaLabel={`${t["breakdown.visitConfirm"]}: ${m.sourceLabel || url}`}
                          title={t["breakdown.visit"]}
                          className={`${styles.iconButton} ${styles.disclosure}`}
                          confirmClassName={styles.textButton}
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className={`${styles.mono} ${styles.costTotal}`}>
                    <span className={styles.label}>{t["breakdown.total"]}</span>
                    <strong>{formatMoney(m.quantity * m.price, locale)}</strong>
                  </div>
                  <div className={styles.materialDelete}>
                    <ConfirmButton
                      label={<TrashIcon />}
                      confirmLabel={t["breakdown.removeConfirm"]}
                      onConfirm={() => onRemoveMaterial(item.id, m.id)}
                      ariaLabel={`${t["breakdown.removeMaterial"]} ${m.description || item.code}`}
                      confirmAriaLabel={`${t["breakdown.removeConfirm"]} ${m.description || item.code}`}
                      className={`${styles.iconButton} ${styles.deleteButton}`}
                      confirmClassName={styles.confirmDelete}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className={styles.costGroups}>
            <div className={styles.breakdownGroup}>
              <h5 className={styles.label}>{t["breakdown.labor"]}</h5>
              <div className={`${styles.costCard} ${styles.labor} ${styles.mono}`}>
                <div>
                  <span className={styles.label}>{es ? "Horas" : "Hours"}</span>
                  <InlineNumber
                    value={breakdown.labor.hours}
                    onCommit={(hours) => onUpdateBreakdown(item.id, { labor: { ...breakdown.labor, hours } })}
                    ariaLabel={`${t["breakdown.laborHours"]} ${item.code}`}
                    format={(n) => `${formatQty(n, locale)} h`}
                    navId={`item:${item.id}:labor:hours`}
                    className={styles.boxedField}
                  />
                </div>
                <div>
                  <span className={styles.label}>{t["breakdown.price"]} / h</span>
                  <InlineNumber
                    value={breakdown.labor.ratePerHour}
                    onCommit={(ratePerHour) => onUpdateBreakdown(item.id, { labor: { ...breakdown.labor, ratePerHour } })}
                    ariaLabel={`${t["breakdown.laborRate"]} ${item.code}`}
                    format={(n) => formatMoney(n, locale)}
                    navId={`item:${item.id}:labor:rate`}
                    className={styles.boxedField}
                  />
                </div>
                <div className={styles.costTotal}>
                  <span className={styles.label}>{t["breakdown.total"]}</span>
                  <strong>{formatMoney(breakdown.labor.hours * breakdown.labor.ratePerHour, locale)}</strong>
                </div>
              </div>
            </div>
            <div className={styles.breakdownGroup}>
              <h5 className={styles.label}>{t["breakdown.other"]}</h5>
              <div className={`${styles.costCard} ${styles.mono} ${styles.otherCost}`}>
                <span className={styles.label}>{t["col.amount"]}</span>
                <InlineNumber
                  value={breakdown.otherCost}
                  onCommit={(otherCost) => onUpdateBreakdown(item.id, { otherCost })}
                  ariaLabel={`${t["breakdown.otherCosts"]} ${item.code}`}
                  format={(n) => formatMoney(n, locale)}
                  navId={`item:${item.id}:other`}
                  className={styles.boxedField}
                />
              </div>
            </div>
          </div>

          <div className={styles.notes}>
            <h5 className={styles.label}>{es ? "Notas de cálculo interno" : "Internal calculation notes"}</h5>
            <InlineText
              value={breakdown.notes}
              onCommit={(notes) => onUpdateBreakdown(item.id, { notes })}
              ariaLabel={`${t["breakdown.notesField"]} ${item.code}`}
              placeholder={t["breakdown.notesPlaceholder"]}
              navId={`item:${item.id}:notes`}
              multiline
              className={styles.boxedField}
            />
          </div>

          <div className={styles.costSummary}>
            <span>{t["breakdown.totalLabel"]} <strong className={styles.mono}>{formatMoney(total, locale)}</strong></span>
            {!matches ? (
              <>
                <span>{t["breakdown.priceLabel"]} <strong className={styles.mono}>{formatMoney(item.price, locale)}</strong></span>
                <span className={styles.warningBadge}>{t["breakdown.differs"]} {formatMoney(diff, locale)}</span>
                <button type="button" onClick={() => onSyncPrice(item.id, total)} className={styles.primaryButton}>
                  {fmt(t["breakdown.useTotal"], { n: formatMoney(total, locale) })}
                </button>
              </>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
