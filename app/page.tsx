import { BudgetsLoader } from "@/components/budget/BudgetsLoader";
import { stitchFonts } from "./stitch-fonts";

export default function Home() {
  return (
    <main className={`${stitchFonts} min-h-screen`}>
      <BudgetsLoader />
    </main>
  );
}
