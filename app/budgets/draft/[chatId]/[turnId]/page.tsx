import { notFound } from "next/navigation";
import { stitchFonts } from "@/app/stitch-fonts";
import { BudgetDraftReview } from "@/components/budget/BudgetDraftReview";
import { isDraftId } from "@/components/budget/budget-draft-path";
import styles from "@/components/budget/BudgetEditor.module.css";

export default async function BudgetDraftPage({ params }: { params: Promise<{ chatId: string; turnId: string }> }) {
  const { chatId, turnId } = await params;
  if (!isDraftId(chatId) || !isDraftId(turnId)) notFound();
  return (
    <main className={`${stitchFonts} ${styles.editor}`}>
      <BudgetDraftReview chatId={chatId} turnId={turnId} />
    </main>
  );
}
