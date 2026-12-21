import { Instrument_Sans, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import { BudgetsLoader } from "@/components/budget/BudgetsLoader";

// The Stitch fonts apply only to the list until the next slices are migrated.
const display = Space_Grotesk({ subsets: ["latin"], variable: "--stitch-display" });
const body = Instrument_Sans({ subsets: ["latin"], variable: "--stitch-body" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--stitch-mono" });

export default function Home() {
  return (
    <main className={`${display.variable} ${body.variable} ${mono.variable} min-h-screen`}>
      <BudgetsLoader />
    </main>
  );
}
