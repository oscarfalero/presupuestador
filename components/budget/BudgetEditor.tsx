"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useShallow } from "zustand/react/shallow";
import { useEditorBudget, useEditorStore } from "./editor-budget-store";
import { isUnpriced } from "@/lib/calc";
import { exportBudgetToExcel, slugify } from "@/lib/exportExcel";
import { ChapterBlock } from "./ChapterBlock";
import { EditorHeader, type DraftHeader } from "./EditorHeader";
import { MetaFields } from "./MetaFields";
import { SummaryBlock } from "./SummaryBlock";
import { BudgetCommercialTerms } from "./BudgetCommercialTerms";
import { UndoToast } from "./UndoToast";
import { useStrings } from "@/lib/locale";
import { fmt } from "@/lib/i18n";
import styles from "./BudgetEditor.module.css";

interface ActiveDrag {
  type: "item" | "chapter";
  id: string;
  label: string;
}

const detectLedgerCollision: CollisionDetection = (args) => {
  const type = args.active.data.current?.type;
  const targets = args.droppableContainers.filter(({ id, data }) =>
    type === "chapter" ? data.current?.type === "chapter" :
      data.current?.type === "item" || String(id).startsWith("chapter-drop-"),
  );
  const scoped = { ...args, droppableContainers: targets };
  if (!args.pointerCoordinates) return closestCenter(scoped);

  const collisions = pointerWithin(scoped);
  if (type !== "item" || collisions.length > 0) return collisions;

  // The expanded row belongs to the same item, but must not change its sortable rect.
  const { x, y } = args.pointerCoordinates;
  const breakdown = document.elementFromPoint(x, y)
    ?.closest<HTMLTableRowElement>("[data-item-breakdown-for]");
  const itemId = breakdown?.dataset.itemBreakdownFor;
  const target = targets.find(({ id }) => id === itemId);
  return target ? [{ id: target.id }] : collisions;
};

/** Document canvas and sortable chapters. */
export function BudgetEditor({ budgetId, draft }: { budgetId: string; draft?: DraftHeader }) {
  const store = useEditorStore();
  const {
    addChapter, renameChapter, removeChapter, addItem, updateItem, removeItem, moveItem, moveChapterTo,
    updateBreakdown, addMaterial, updateMaterial, removeMaterial,
  } = useEditorBudget(useShallow((s) => ({
    addChapter: s.addChapter, renameChapter: s.renameChapter, removeChapter: s.removeChapter,
    addItem: s.addItem, updateItem: s.updateItem, removeItem: s.removeItem, moveItem: s.moveItem,
    moveChapterTo: s.moveChapterTo, updateBreakdown: s.updateBreakdown, addMaterial: s.addMaterial,
    updateMaterial: s.updateMaterial, removeMaterial: s.removeMaterial,
  })));
  const budget = useEditorBudget((s) => s.budgets[budgetId]);
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);

  useEffect(() => {
    if (store.getState().activeId !== budgetId) store.getState().setActiveBudget(budgetId);
  }, [budgetId, store]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const t = useStrings();
  const [exporting, setExporting] = useState<null | "excel" | "pdf">(null);
  const [exportError, setExportError] = useState(false);

  const [freshChapterId, setFreshChapterId] = useState<string | null>(null);
  const freshChapterTimer = useRef<number | null>(null);

  useEffect(() => {
    const ref = freshChapterTimer;
    return () => {
      if (ref.current !== null) {
        window.clearTimeout(ref.current);
        ref.current = null;
      }
    };
  }, []);

  const handleAddChapter = () => {
    const id = addChapter(t["chapter.newTitle"]);
    if (freshChapterTimer.current !== null) window.clearTimeout(freshChapterTimer.current);
    setFreshChapterId(id);
    freshChapterTimer.current = window.setTimeout(() => setFreshChapterId(null), 250);
  };

  if (!budget) {
    return (
      <div className={styles.feedback}>
        <h1>{t["budgets.notFound"]}</h1>
        <Link href="/">{t["budgets.backToList"]}</Link>
      </div>
    );
  }

  const chapters = [...budget.chapters].sort((a, b) => a.order - b.order);
  const unpriced = budget.items.filter(isUnpriced);

  // Export the route's document, not whichever budget becomes active
  // if the user navigates while the libraries are loading.
  const handleExport = async (kind: "excel" | "pdf") => {
    if (draft || exporting) return;
    const current = store.getState().budgets[budgetId];
    if (!current) return;
    setExporting(kind);
    setExportError(false);
    try {
      if (kind === "excel") {
        await exportBudgetToExcel(current);
      } else {
        const [{ pdf }, { BudgetPdfDocument }] = await Promise.all([
          import("@react-pdf/renderer"),
          import("./BudgetPdfDocument"),
        ]);
        const blob = await pdf(<BudgetPdfDocument budget={current} />).toBlob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${slugify(current.number || current.name) || "budget"}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch {
      setExportError(true);
    } finally {
      setExporting(null);
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const type = active.data.current?.type as ActiveDrag["type"] | undefined;
    if (type === "item") {
      const item = budget.items.find((i) => i.id === active.id);
      setActiveDrag({ type, id: String(active.id), label: item ? `${item.code} ${item.title}` : "Item" });
    } else if (type === "chapter") {
      const chapter = chapters.find((c) => c.id === active.id);
      setActiveDrag({
        type,
        id: String(active.id),
        label: chapter ? `${chapter.order + 1}. ${chapter.title}` : "Chapter",
      });
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDrag(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const type = active.data.current?.type as string | undefined;

    if (type === "chapter") {
      // `over` can be another chapter or an item inside a chapter.
      const targetChapterId =
        typeof over.id === "string" && over.id.startsWith("chapter-drop-")
          ? over.id.replace("chapter-drop-", "")
          : (budget.items.find((i) => i.id === over.id)?.chapterId ?? String(over.id));
      const toIndex = chapters.findIndex((c) => c.id === targetChapterId);
      if (toIndex >= 0) moveChapterTo(String(active.id), toIndex);
      return;
    }

    if (type === "item") {
      const moving = budget.items.find((i) => i.id === active.id);
      if (!moving) return;
      let targetChapterId: string;
      let targetIndex: number;
      if (typeof over.id === "string" && over.id.startsWith("chapter-drop-")) {
        targetChapterId = over.id.replace("chapter-drop-", "");
        targetIndex = budget.items.filter((i) => i.chapterId === targetChapterId).length;
      } else {
        const target = budget.items.find((i) => i.id === over.id);
        if (!target) return;
        targetChapterId = target.chapterId;
        const inTarget = [...budget.items]
          .filter((i) => i.chapterId === targetChapterId)
          .sort((a, b) => a.order - b.order);
        const overFullIndex = inTarget.findIndex((i) => i.id === target.id);
        targetIndex = inTarget
          .filter((i) => i.id !== moving.id)
          .findIndex((i) => i.id === target.id);
        // Dropping over an item while moving down means landing *after* it:
        // the filtered list lost the moving item, so shift by one.
        if (targetChapterId === moving.chapterId) {
          const currentIndex = inTarget.findIndex((i) => i.id === moving.id);
          if (currentIndex >= 0 && currentIndex < overFullIndex) targetIndex += 1;
          if (targetIndex === currentIndex) return;
        }
      }
      moveItem(moving.id, targetChapterId, targetIndex);
    }
  };

  const Canvas = draft ? "fieldset" : "div";
  return (
    <div data-budget-editor={draft ? undefined : budgetId} data-budget-draft-editor={draft ? budgetId : undefined}>
      <EditorHeader budget={budget} unpriced={unpriced} draft={draft} exporting={exporting} exportError={exportError} onExport={(kind) => void handleExport(kind)} />
      <Canvas className={styles.canvas} disabled={draft?.locked}>
        {draft && <legend className="sr-only">{draft.label}</legend>}
        <div className={styles.twoColumns}>
          <MetaFields budget={budget} />
          <SummaryBlock budget={budget} chapters={chapters} unpricedCount={unpriced.length} />
        </div>

        <BudgetCommercialTerms budget={budget} />

        <section className={styles.chapters} aria-labelledby="budget-chapters-heading">
          <div className={styles.chaptersHeader}>
            <div className={styles.chapterHeading}>
              <h2 id="budget-chapters-heading">{t["section.chapters"]}</h2>
              <span>{fmt(t[chapters.length === 1 ? "editor.chapterCount.one" : "editor.chapterCount.other"], { n: chapters.length })}</span>
            </div>
            {chapters.length ? <button type="button" className={styles.secondary} onClick={handleAddChapter}>{t["chapter.add"]}</button> : null}
          </div>
          <DndContext
            sensors={sensors}
            collisionDetection={detectLedgerCollision}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={() => setActiveDrag(null)}
          >
            {chapters.length === 0 ? (
              <div className={styles.empty}>
                <h3>{t["empty.title"]}</h3>
                <p>{t["empty.body"]}</p>
                <button type="button" onClick={handleAddChapter} className={styles.primary}>{t["empty.cta"]}</button>
              </div>
            ) : (
              <div className={styles.chapterList}>
                <SortableContext items={chapters.map((c) => c.id)} strategy={verticalListSortingStrategy}>
                  {chapters.map((ch) => (
                    <ChapterBlock
                      key={ch.id}
                      chapter={ch}
                      items={budget.items.filter((i) => i.chapterId === ch.id)}
                      allItems={budget.items}
                      fresh={freshChapterId === ch.id}
                      onRename={renameChapter}
                      onAddItem={addItem}
                      onUpdateItem={updateItem}
                      onRemoveItem={removeItem}
                      onRemoveChapter={removeChapter}
                      onUpdateBreakdown={updateBreakdown}
                      onAddMaterial={addMaterial}
                      onUpdateMaterial={updateMaterial}
                      onRemoveMaterial={removeMaterial}
                    />
                  ))}
                </SortableContext>
              </div>
            )}
            <DragOverlay dropAnimation={null} zIndex={35} style={{ pointerEvents: "none" }}>
              {activeDrag ? <div className={styles.dragOverlay}>{activeDrag.label}</div> : null}
            </DragOverlay>
          </DndContext>
        </section>
      </Canvas>
      {!draft?.locked && <UndoToast />}
    </div>
  );
}
