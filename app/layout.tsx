import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { LocaleHydrator } from "@/components/LocaleHydrator";
import { CloudSync } from "@/components/budget/CloudSync";
import { BudgetAssistant } from "@/components/budget/BudgetAssistant";
import { ManagedBudgetChat } from "@/components/budget/ManagedBudgetChat";
import { hasAssistantPilot } from "@/lib/budget-assistant";
import { managedChatEnabled } from "@/lib/managed-chat";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Presupuestador",
  description: "Local-first budget builder with price breakdowns and exports.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* Extensions can add attributes directly to body before React hydrates. */}
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <ThemeProvider>
          <LocaleHydrator />
          <CloudSync />
          {children}
          {hasAssistantPilot() && (managedChatEnabled() ? <ManagedBudgetChat /> : <BudgetAssistant />)}
        </ThemeProvider>
      </body>
    </html>
  );
}
