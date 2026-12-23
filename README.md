# Presupuestador

Local-first budget builder for renovation and construction work, with optional cloud sync and a managed assistant pilot.

## Vision

A simple localhost web app to create beautiful, well-structured budgets:

- Budget with name, details, client, date, and a **global editable VAT %** (presets **10% / 21%**).
- Chapters/sections grouping items, auto-numbered (`1`, `1.1`, `1.2`, `2.1`…).
- Items with title, description, UM (`ud, m, m2, m3, ml, kg, h, pa, %`), quantity, price, amount (`qty × price`).
- Web-style table with **inline editing** (no modals/popups) and **drag & drop** reordering.
- Per-item **internal price breakdown** (materials + source links, labor hours × rate, other costs, notes). **Editor-only: never shown to the client or included in client exports.**
- Client **Excel and PDF export** (chapters, numbering, subtotals, VAT, total — no breakdown).

The [managed assistant pilot](docs/assistant-pilot.md) adds an optional floating chat for direct budget edits. Access and native price research have separate gates. Original uploads are disabled on hosted deployments. In isolated development, the agent can prepare an editable draft that only the user can save; see the [security and data policy](docs/managed-agent-safety.md).

## Tech stack

- Next.js (App Router) + TypeScript + Tailwind CSS
- Zustand (persisted to localStorage for the MVP) — see `lib/store.ts`
- dnd-kit (drag & drop), ExcelJS (Excel export), @react-pdf/renderer (PDF export)
- Domain core: `lib/budget-types.ts` (model), `lib/calc.ts` (amounts, totals, renumbering)
- Optional Supabase Auth, budget sync and private Realtime notifications

## Getting started

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

```bash
pnpm build
pnpm lint
```

Without Supabase credentials the app runs local-only. For authenticated development and versioned writes, follow the [local Supabase setup](docs/supabase-operations.md#run-the-cloud-app-locally). Apply all migrations to the disposable stack, use invited test accounts and keep server credentials out of the browser and repository.

Legacy accounts sync a debounced snapshot (last write wins). Accounts cut over to versioned sync save budgets individually and can recover conflicting drafts without replacing the saved budget. Signing out clears the local account cache. See the [cutover checklist](docs/supabase-operations.md#cutover-checklist-for-68) for the distinction and [UI acceptance checks](docs/ui-acceptance.md) for a local rehearsal.

## Local Supabase and database safety

For cloud development, use a local Supabase stack and fictional data. See the [Supabase operations runbook](docs/supabase-operations.md) for setup, isolation checks, the production backup and restore gate, and the rollback for account provisioning. Do not apply a production migration before verifying a restorable backup.

## Deploy (Vercel, issue #47)

1. https://vercel.com → Add New → Project → import
   `oscarfalero/presupuestador` (production branch `main`).
2. Set the Production environment variables. If a PR preview needs cloud
   features, configure Preview with a separate test project and fictional data:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://xyzcompany.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...
```

3. Deploy. With the env vars set, the whole app sits behind the
   Supabase login (`proxy.ts` redirects everything to `/login`) —
   that gate IS the beta protection and works on every Vercel plan.
   Optionally enable Vercel Deployment Protection as a second layer
   if your plan includes it.
4. Without env vars a deployment runs local-only and ungated — never
   use that for the public beta URL.

Custom domain: out of scope for now.

## Project layout

```
app/page.tsx                              -> budgets workspace
app/budgets/[id]/page.tsx                 -> budget editor
app/account/page.tsx                     -> company and account settings
app/account/preferences/page.tsx         -> internal budgeting preferences
app/login/page.tsx                       -> closed-beta sign-in
components/budget/BudgetTheme.module.css -> shared UI tokens
components/budget/ManagedBudgetChat.tsx  -> account-gated agent panel
lib/budget-types.ts                       -> budget, chapter, item and breakdown model
lib/calc.ts                               -> amounts, subtotals, VAT and numbering
lib/store.ts                             -> local budget store
lib/clientExport.ts                      -> client-safe export projection
```

## Roadmap (see GitHub Issues)

- v0.1 editor: inline editing, chapters/items CRUD, dnd-kit reorder, breakdown panel
- v0.2 polish: budgets list, duplicate, Excel/PDF design parity, validation
- AI: [managed chat pilot](docs/assistant-pilot.md) for direct, versioned budget edits and item recovery. See the [operations runbook](docs/supabase-operations.md) for admission and offline safety checks.
- v2 accounts: users, onboarding/setup, favourite suppliers
