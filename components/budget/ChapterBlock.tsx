"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDndContext, useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { chapterSubtotal } from "@/lib/calc";
import type { BudgetItem, Chapter, ItemBreakdown, MaterialCost } from "@/lib/budget-types";
import { InlineText } from "./inline-fields";
import { GripIcon, SortableItemRow } from "./SortableItemRow";
import { ItemBreakdownPanel } from "./ItemBreakdownPanel";
import { ConfirmButton, TrashIcon } from "./ConfirmButton";
import { useStrings, useLocale } from "@/lib/locale";
import { formatMoney } from "@/lib/format";
import { requestEditFocus } from "@/lib/edit-focus";
import styles from "./BudgetChapters.module.css";

interface ChapterBlockProps {
  chapter: Chapter;
  items: BudgetItem[];
  allItems: BudgetItem[];
  /** Freshly created section: plays the enter animation once. */
  fresh?: boolean;
  onRename: (id: string, title: string) => void;
  onAddItem: (chapterId: string, title: string) => string;
  onUpdateItem: (id: string, patch: Partial<BudgetItem>) => void;
  onRemoveItem: (id: string) => void;
  onRemoveChapter: (id: string) => void;
  onUpdateBreakdown: (itemId: string, patch: Partial<ItemBreakdown>) => void;
  onAddMaterial: (itemId: string) => void;
  onUpdateMaterial: (itemId: string, materialId: string, patch: Partial<MaterialCost>) => void;
  onRemoveMaterial: (itemId: string, materialId: string) => void;
}

/** Draggable chapter section. Whole-section drag via the header grip;
 *  items are independently sortable, including across chapters. */
export function ChapterBlock({ chapter, items, allItems, fresh, onRename, onAddItem, onUpdateItem, onRemoveItem, onRemoveChapter, onUpdateBreakdown, onAddMaterial, onUpdateMaterial, onRemoveMaterial }: ChapterBlockProps) {
  const { active } = useDndContext();
  const dragType = active?.data.current?.type;
  const {
    attributes,
    listeners,
    setNodeRef: setSortRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: chapter.id,
    data: { type: "chapter" },
    disabled: { droppable: dragType === "item" },
  });

  // Measure only the append area, so it doesn't compete with the item rows.
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `chapter-drop-${chapter.id}`,
    disabled: dragType === "chapter",
  });

  const sorted = [...items].sort((a, b) => a.order - b.order);
  const t = useStrings();
  const locale = useLocale();
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [freshId, setFreshId] = useState<string | null>(null);
  const freshTimer = useRef<number | null>(null);

  useEffect(() => {
    const ref = freshTimer;
    return () => {
      if (ref.current !== null) {
        window.clearTimeout(ref.current);
        ref.current = null;
      }
    };
  }, []);
  // Nav id of a row added this commit; focused via layout effect so the
  // fresh row opens in edit mode before paint (no prop drilling, no
  // prop-derived state).
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current) {
      const navId = pendingFocus.current;
      pendingFocus.current = null;
      requestEditFocus(navId);
    }
  });

  const toggle = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleAddItem = () => {
    const id = onAddItem(chapter.id, t["item.newTitle"]);
    pendingFocus.current = `item:${id}:title`;
    if (freshTimer.current !== null) window.clearTimeout(freshTimer.current);
    setFreshId(id);
    freshTimer.current = window.setTimeout(() => setFreshId(null), 250);
  };

  const handleRemoveItem = (id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    onRemoveItem(id);
  };

  return (
    <section
      ref={setSortRef}
      aria-labelledby={`chapter-title-${chapter.id}`}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      className={`${styles.chapter}${fresh ? " anim-enter" : ""}`}
    >
      <header className={styles.chapterHeader}>
        <button
          ref={setActivatorNodeRef}
          type="button"
          aria-label={`${t["chapter.drag"]} ${chapter.order + 1}`}
          title={t["chapter.reorderHint"]}
          {...attributes}
          {...listeners}
          className={`${styles.iconButton} ${styles.grip}`}
        >
          <GripIcon />
        </button>
        <h3 id={`chapter-title-${chapter.id}`} aria-label={`${chapter.order + 1}. ${chapter.title}`} className={styles.chapterTitle}>
          <span>{chapter.order + 1}.</span>
          <InlineText
            value={chapter.title}
            onCommit={(title) => onRename(chapter.id, title)}
            ariaLabel={`${t["chapter.titleField"]} ${chapter.order + 1}`}
            required
            navId={`chapter:${chapter.id}:title`}
          />
        </h3>
        <span className={styles.subtotal}>
          {t["chapter.subtotal"]} {formatMoney(chapterSubtotal(allItems, chapter.id), locale)}
        </span>
        <ConfirmButton
          label={<TrashIcon />}
          confirmLabel={t["chapter.deleteConfirm"]}
          onConfirm={() => onRemoveChapter(chapter.id)}
          ariaLabel={`${t["chapter.delete"]} ${chapter.order + 1}`}
          confirmAriaLabel={`${t["chapter.deleteConfirm"]} ${chapter.order + 1}`}
          className={`${styles.iconButton} ${styles.deleteButton}`}
          confirmClassName={styles.confirmDelete}
        />
      </header>

      <table role="table" aria-labelledby={`chapter-title-${chapter.id}`} className={styles.ledger}>
        <colgroup>
          <col className={styles.codeCol} />
          <col />
          <col className={styles.unitCol} />
          <col className={styles.quantityCol} />
          <col className={styles.moneyCol} />
          <col className={styles.moneyCol} />
          <col className={styles.actionsCol} />
        </colgroup>
        <thead role="rowgroup" className={styles.ledgerHead}>
          <tr role="row">
            <th role="columnheader" scope="col">{t["col.code"]}</th>
            <th role="columnheader" scope="col">{t["col.title"]}</th>
            <th role="columnheader" scope="col" className={styles.unitCell}>{t["col.um"]}</th>
            <th role="columnheader" scope="col" className={styles.numericCell}>{t["col.qty"]}</th>
            <th role="columnheader" scope="col" className={styles.numericCell}>{t["col.price"]}</th>
            <th role="columnheader" scope="col" className={styles.numericCell}>{t["col.amount"]}</th>
            <th role="columnheader" scope="col" className={styles.numericCell}>{locale === "es" ? "Acciones" : "Actions"}</th>
          </tr>
        </thead>
        <tbody role="rowgroup" className={styles.ledgerBody}>
          <SortableContext items={sorted.map((i) => i.id)} strategy={verticalListSortingStrategy}>
            {sorted.map((item) => {
              const open = openIds.has(item.id);
              return (
                <Fragment key={item.id}>
                  <SortableItemRow
                    item={item}
                    chapterId={chapter.id}
                    expanded={open}
                    fresh={freshId === item.id}
                    onToggleBreakdown={() => toggle(item.id)}
                    onRemoveItem={handleRemoveItem}
                    onUpdate={onUpdateItem}
                  />
                  <tr role="row" id={`item-breakdown-${item.id}`} data-item-breakdown-for={open ? item.id : undefined} hidden={!open}>
                    <td role="cell" colSpan={7} className={styles.breakdownCell}>
                      {open ? (
                        <ItemBreakdownPanel
                          item={item}
                          onUpdateBreakdown={onUpdateBreakdown}
                          onAddMaterial={onAddMaterial}
                          onUpdateMaterial={onUpdateMaterial}
                          onRemoveMaterial={onRemoveMaterial}
                          onSyncPrice={(id, price) => onUpdateItem(id, { price })}
                        />
                      ) : null}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </SortableContext>
        </tbody>
      </table>
      <footer ref={setDropRef} className={styles.chapterFooter} data-over={isOver || undefined}>
        {sorted.length === 0 ? <p className={styles.emptyDrop}>{t["chapter.dropHint"]}</p> : null}
        <button type="button" onClick={handleAddItem} className={styles.textButton}>
          {t["item.add"]}
        </button>
      </footer>
    </section>
  );
}
