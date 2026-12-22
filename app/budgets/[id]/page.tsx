import { BudgetEditorLoader } from "@/components/budget/BudgetEditorLoader";
import styles from "@/components/budget/BudgetEditor.module.css";
import { stitchFonts } from "../../stitch-fonts";

export default async function BudgetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className={`${stitchFonts} ${styles.editor}`}>
      <BudgetEditorLoader budgetId={id} />
    </main>
  );
}
