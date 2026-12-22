import { LoginForm } from "@/components/budget/LoginForm";
import styles from "@/components/budget/BudgetEntry.module.css";
import { stitchFonts } from "../stitch-fonts";

export default function LoginPage() {
  return (
    <main className={`${stitchFonts} ${styles.page}`}>
      <LoginForm />
    </main>
  );
}
