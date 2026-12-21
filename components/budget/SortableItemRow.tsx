"use client";

import { useDndContext } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { itemAmount, isUnpriced } from "@/lib/calc";
import type { BudgetItem } from "@/lib/budget-types";
import { InlineNumber, InlineText, InlineUnit } from "./inline-fields";
import { ConfirmButton, TrashIcon } from "./ConfirmButton";
import { useLocale, useStrings } from "@/lib/locale";
import { formatMoney, formatQty } from "@/lib/format";
import styles from "./BudgetChapters.module.css";

export function GripIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <circle cx="6" cy="4" r="1.2" /><circle cx="10" cy="4" r="1.2" />
      <circle cx="6" cy="8" r="1.2" /><circle cx="10" cy="8" r="1.2" />
      <circle cx="6" cy="12" r="1.2" /><circle cx="10" cy="12" r="1.2" />
    </svg>
  );
}

function ReceiptIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 3h14v18l-2.3-1.4-2.4 1.4-2.3-1.4-2.3 1.4-2.4-1.4L5 21z" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 2.5 14 13H2L8 2.5Zm0 4v2.75m0 1.75v.25" />
    </svg>
  );
}

interface SortableItemRowProps {
  item: BudgetItem;
  chapterId: string;
  expanded: boolean;
  /** Freshly created row: plays the enter animation once. */
  fresh?: boolean;
  /** Removed row, kept mounted ~180ms for the exit animation. */
  onToggleBreakdown: () => void;
  onRemoveItem: (id: string) => void;
  onUpdate: (id: string, patch: Partial<BudgetItem>) => void;
}

/** Item drag listeners live only on the grip, leaving the cells editable. */
export function SortableItemRow({ item, chapterId, expanded, fresh, onToggleBreakdown, onRemoveItem, onUpdate }: SortableItemRowProps) {
  const { active } = useDndContext();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    data: { type: "item", chapterId },
    disabled: { droppable: active?.data.current?.type === "chapter" },
  });
  const unpriced = isUnpriced(item);
  const t = useStrings();
  const locale = useLocale();
  const priceMissing = item.price === 0;
  const qtyMissing = item.quantity === 0;
  const warningLabel = priceMissing
    ? (locale === "es" ? "Sin precio" : "No price")
    : (locale === "es" ? "Sin cantidad" : "No quantity");

  return (
    <tr
      role="row"
      ref={setNodeRef}
      id={`item-row-${item.id}`}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      data-unpriced={unpriced || undefined}
      data-expanded={expanded || undefined}
      className={`${styles.itemRow}${fresh ? " anim-enter" : ""}`}
    >
      <th role="rowheader" scope="row" className={styles.codeCell}>
        <div className={styles.codeContent}>
          <button
            ref={setActivatorNodeRef}
            type="button"
            aria-label={`${t["item.drag"]} ${item.code}`}
            title={t["item.reorderHint"]}
            {...attributes}
            {...listeners}
            className={`${styles.iconButton} ${styles.grip}`}
          >
            <GripIcon />
          </button>
          <span>{item.code}</span>
        </div>
      </th>
      <td role="cell" className={styles.itemText}>
        <div className={styles.itemTitle}>
          <InlineText
            value={item.title}
            onCommit={(title) => onUpdate(item.id, { title })}
            ariaLabel={`${t["item.titleField"]} ${item.code}`}
            required
            navId={`item:${item.id}:title`}
          />
          {unpriced ? <span className={styles.warningBadge}><WarningIcon />{warningLabel}</span> : null}
        </div>
        <InlineText
          value={item.description}
          onCommit={(description) => onUpdate(item.id, { description })}
          ariaLabel={`${t["item.descField"]} ${item.code}`}
          placeholder={t["item.titlePlaceholder"]}
          navId={`item:${item.id}:desc`}
          multiline
          className={styles.description}
        />
      </td>
      <td role="cell" className={`${styles.unitCell} ${styles.mono}`}>
        <span aria-hidden className={styles.mobileLabel}>{t["col.um"]}</span>
        <InlineUnit
          value={item.um}
          onCommit={(um) => onUpdate(item.id, { um })}
          ariaLabel={`${t["item.umField"]} ${item.code}`}
          navId={`item:${item.id}:um`}
        />
      </td>
      <td role="cell" className={`${styles.numericCell} ${styles.mono}`}>
        <span aria-hidden className={styles.mobileLabel}>{t["col.qty"]}</span>
        <InlineNumber
          value={item.quantity}
          onCommit={(quantity) => onUpdate(item.id, { quantity })}
          ariaLabel={`${t["item.qtyField"]} ${item.code}${qtyMissing ? ` — ${t["item.missingQty"]}` : ""}`}
          format={(n) => formatQty(n, locale)}
          navId={`item:${item.id}:qty`}
          title={qtyMissing ? t["item.missingQty"] : undefined}
          className={qtyMissing ? styles.missing : undefined}
        />
      </td>
      <td role="cell" className={`${styles.numericCell} ${styles.mono}`}>
        <span aria-hidden className={styles.mobileLabel}>{t["col.price"]}</span>
        <InlineNumber
          value={item.price}
          onCommit={(price) => onUpdate(item.id, { price })}
          ariaLabel={`${t["item.priceField"]} ${item.code}${priceMissing ? ` — ${t["item.missingPrice"]}` : ""}`}
          format={(n) => formatMoney(n, locale)}
          navId={`item:${item.id}:price`}
          title={priceMissing ? t["item.missingPrice"] : undefined}
          className={priceMissing ? styles.missing : undefined}
        />
      </td>
      <td role="cell" className={`${styles.numericCell} ${styles.mono} ${styles.amount}`}>
        <span aria-hidden className={styles.mobileLabel}>{t["col.amount"]}</span>
        <strong>{formatMoney(itemAmount(item), locale)}</strong>
      </td>
      <td role="cell" className={styles.actionCell}>
        <div className={styles.rowActions}>
          <button
            type="button"
            onClick={onToggleBreakdown}
            aria-expanded={expanded}
            aria-controls={`item-breakdown-${item.id}`}
            aria-label={expanded ? `${t["detail.collapse"]} ${item.code}` : `${t["detail.expand"]} ${item.code}`}
            title={t["detail.toggle"]}
            className={`${styles.iconButton} ${styles.disclosure}`}
          >
            <ReceiptIcon />
          </button>
          <ConfirmButton
            label={<TrashIcon />}
            confirmLabel={t["item.deleteConfirm"]}
            onConfirm={() => onRemoveItem(item.id)}
            ariaLabel={`${t["item.delete"]} ${item.code}`}
            confirmAriaLabel={`${t["item.deleteConfirm"]} ${item.code}`}
            className={`${styles.iconButton} ${styles.deleteButton}`}
            confirmClassName={styles.confirmDelete}
          />
        </div>
      </td>
    </tr>
  );
}
