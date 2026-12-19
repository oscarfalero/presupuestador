# Develop locally and protect the production database

## Run the cloud app locally

Use Docker Desktop (or a compatible runtime), Node.js, and pnpm. Install the PostgreSQL client (`psql`) to run the SQL checks. Run these commands from the repository root in an **unlinked** checkout:

```bash
npx --yes supabase@3.6.0 start
npx --yes supabase@3.6.0 status
```

Set `NEXT_PUBLIC_SUPABASE_URL` in `.env.local` to the **local** API URL shown by `status` (normally `http://127.0.0.1:54321`). Set `NEXT_PUBLIC_SUPABASE_ANON_KEY` to the local publishable or legacy anon key, never the secret/service-role key. Run `pnpm dev` and use `http://localhost:3000`. If you omit both variables, the app still runs without Supabase.

Use local Studio (normally `http://127.0.0.1:54323`) to create confirmed test users with passwords. Sign in as each user in a separate browser profile and use fictional budgets. Self-registration is disabled. To smoke-test the invitation itself, point the local invite email template at `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/account`, then send an invite from local Studio and use the local mail viewer from `status`. Do not send test invitations through production.

To rebuild **only the disposable local database** and run the isolation checks:

```bash
npx --yes supabase@3.6.0 db reset
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/account_isolation.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/versioned_budgets.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/budget_service.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/budget_cutover.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/budget_realtime.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/budget_proposals.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/budget_assistant_history.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/assistant_attachment_queue.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/assistant_conversation_history.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/managed_agent_chat.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/managed_agent_recovery.sql
psql 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' -X -v ON_ERROR_STOP=1 -f supabase/checks/managed_agent_revisions.sql
```

`db reset` discards local data. Do not add a remote flag or connect a development checkout to production. The SQL checks use two test identities and roll back their fixtures. For an end-to-end check, also use each signed-in test user's own session against the local Data API: each can read their own account and membership, but querying the other account ID returns no rows and attempting to change a membership fails.

## Reconcile a managed agent turn after a restart

On the isolated pilot only, apply migrations `0012` and `0013`. Configure the server and recovery process with the same dedicated `MANAGED_CHAT_RECOVERY_SECRET` (at least 32 characters). Keep it in a private environment file or secret store, separate from the provider and Supabase keys. Set `MANAGED_CHAT_RECOVERY_ORIGIN` to the exact app origin if it differs from `http://127.0.0.1:3005`.

With those variables loaded, run `node scripts/managed-chat-recovery.mjs --watch`. Without `--watch`, it checks one batch and exits. When the machine secret is configured, keep the worker running: it replaces the short post-response fallback. It can be restarted without resubmitting an initial model request; unreleased recovery claims expire after 90 seconds. The browser can also reconcile a pending answer when the conversation is opened. Explicit user revisions are durably queued and can retry delivery with the same provider idempotency key if the acknowledgment was lost.

For a local rehearsal, submit a fictional request, close the browser, restart Next.js, then start the recovery process. Check the persisted chat outcome and versioned budget rather than relying on streamed text. A terminal model failure is visible in the conversation and cannot save a late or partial result. To test steering, change a quantity while a job is working. The old instruction should show as replaced; verify the revision alone saved and retained its PDF evidence. If the original already saved, the revision endpoint rejects the change instead of disguising it as a replacement. Do not enable the managed feature or its worker in production before the release and security gates.

## Rehearse saved quote defaults

On the isolated pilot, apply migrations `0015`–`0016`, run `supabase/checks/assistant_quote_context.sql` and `supabase/checks/managed_company_preferences.sql`, and set `MANAGED_QUOTE_CONTEXT=1`. Start a **new chat** so the managed session registers both company preference topics. Do not send real company values to the provider before #88 review.

In **Account → Preferences**, edit the predefined hourly rate and instructions. Wait for the company profile to sync, then ask for the saved values. The assistant reads those fields on demand; clearing the hourly field does not fall back to the old pilot rate. Ask for a quote at a different rate for that job only, then verify the budget and profile independently. Public-price queries must not include private preference text or rates; public supplier names or domains can guide native search.

The separate pilot API `/api/assistant-quote-context` is only for optional VAT (`ratePercent`), markup (`markupOnCostPercent`), and personal presentation (`detail`). Archived or expired values are unavailable to new tool reads. Changing or clearing an entry does not delete older tool responses from provider history.

## Rehearse open web research

On the isolated development server with synthetic data only, set `MANAGED_NATIVE_WEB_SEARCH=1`. Start a **new chat**: the Agents API configures tools when the session is created. No database migration is needed. Original uploads are disabled in this mode. Outside Vercel Production, this flag only works in development against a loopback Supabase URL. Model instructions not to include private data in queries are not a privacy boundary.

Ask for an editable quote for a fictional 5 m² bathroom renovation with standard finishes. Include a detail such as a chrome hydraulic towel radiator without telling the assistant to search. Check the provider's turn items for `web_search_call` and the saved budget for the result. The request remains verbatim; the model chooses all query terms, products and public websites. For a price published with VAT, check that the model saves the net cost when it can determine the supplier's rate and records the gross amount, rate, calculation and product link privately. The app does not fetch supplier pages or require a receipt in native web mode. It still validates edits, calculates totals and preserves version checks. Published product prices do not establish shipping, availability or the job's VAT.

For supplier-first QA, use a synthetic account with `MANAGED_QUOTE_CONTEXT=1` and a chat that has `read_quote_context`. Save a public supplier preference in **Cuenta → Preferencias**. Check that the model reads the preference before its first search, tries that supplier first, and looks elsewhere only for unresolved materials. It should stop at the first usable reference for each material, keep evidence for supply even if installation is pending, and not search again on a quantity-only edit. These are model instructions, not a call limit; the existing session spend control is unchanged.

To opt in the text-only Vercel Production pilot, set `MANAGED_NATIVE_WEB_SEARCH=1` and list the approved **account IDs** in comma-separated `MANAGED_NATIVE_WEB_ACCOUNTS`. Each must already be admitted by `BUDGET_ASSISTANT_ACCOUNTS`. The singular `MANAGED_NATIVE_WEB_ACCOUNT` is a fallback only if the list variable is unset. `MANAGED_CHAT_ORIGINALS` must be `0`. Start a **new chat** to acquire native search. Existing native chats keep their tools; the retired fixed-catalog tool is no longer registered or executed, even if `MANAGED_PUBLIC_PRICE_SEARCH` is still set. Chats with that retired tool require a new conversation. Previously saved budgets and sources are unchanged. Without native access there is no public price tool. Use fictitious requests only and do not include personal or client data, originals, private rates or addresses in production pilot test messages. Native search queries are generated by the model and cannot be inspected by the app before the provider runs them.

To stop new native admissions, remove or disable `MANAGED_NATIVE_WEB_SEARCH` and redeploy. Existing native sessions refuse new messages and revisions when the gate is disabled; start a new chat to continue without public price research. For an immediate stop or to fence pending writes during rollback, pause the assistant with the documented database kill switch first.

## Rehearse originals with isolated public research

In development only, use the loopback Supabase stack and a designated synthetic account already admitted to managed chat. Set `MANAGED_CHAT_ORIGINALS=1`, `MANAGED_NATIVE_WEB_SEARCH=0`, and `MANAGED_ISOLATED_WEB_QA_ACCOUNT` to that account ID. Start a **new chat**. The private Terra `low` session receives the original bytes with sandbox networking disabled and no native `web_search`. Its only public research path is a separate Terra `low` request with a bounded list of product specifications and optional public supplier domains, not the file, open budget or chat history.

Use a fictitious PDF or workbook containing a known measurement, an applicable price, an old price with unclear VAT, and a material without a price. Ask for a provisional saved quote. Check the editable measurement, source locator and applicable document price; the old price should remain reference-only until clarified. Check provider turn items: only the missing product should reach the research function, with no synthetic internal identifier. Confirm the saved quote independently. Turning off the experimental gate retires isolated sessions rather than switching them to native search.

For the hosted validation on Vercel Production, leave `MANAGED_CHAT_ORIGINALS=0` and list approved account IDs in comma-separated `MANAGED_ORIGINALS_BETA_ACCOUNTS`; they must also be on the native search list. The singular `MANAGED_ORIGINALS_BETA_ACCOUNT` is a fallback only if the list variable is unset. Use only fictitious files or files with no client data. Start a new chat and attach the files on its first message; follow-ups are text. Text-only chats retain native search. Hosted research runs only through the leased recovery worker. The app wakes it when an attached job or a status check detects pending research; the schedule is a fallback. Revoking the new variable and redeploying stops uploads and retires isolated sessions without removing their saved budgets or disabling native chats.

Free-text specifications can still carry private information; the allowed field shape and canary checks do not prove otherwise. Originals still go to OpenAI. The recovery lease prevents concurrent paid calls but cannot prevent replay after a worker crash; Responses usage is billed separately from Agents session spend. Before wider use, address data policy and outbound query controls in #102 and resolve durable call deduplication and separate usage accounting.

## Rehearse navigation from the managed chat

On the isolated pilot, apply `0017_managed_budget_navigation.sql` and run `supabase/checks/managed_budget_navigation.sql`. From **Account → Preferences**, ask the chat to create a fictional budget. Verify the editor opens after saving, and that the conversation stays open. Ask to open an existing budget by a unique name, then edit it without repeating the name. Use two names sharing a fragment to verify the assistant asks for clarification and does not navigate. Old replies and background or conflicted drafts never trigger auto-navigation; use the budget link if automatic navigation was deferred.

## Production release gate: back up, verify, then migrate

For the managed assistant, also rehearse [emergency stop, retention and restore](assistant-emergency-and-retention.md) with the operator and settle the provider data policy. Merging code does not authorize applying migrations or enabling any real accounts.

Do not run a production migration unless the operator has explicitly approved the release, a backup exists outside the repository, and a production-like restore has succeeded. Rehearse on an isolated target first, then take a **fresh** pre-change backup. Treat the dump as sensitive: it contains customer data and may contain Auth password hashes. Use encrypted restricted storage, keep a separate recoverable copy, and record the time, protected location, checksums and operator. Never attach dumps or connection strings to GitHub or load production data into a developer's local instance.

1. Confirm the production project reference, PostgreSQL version and applied migration history. Older installations may have run `0001_beta.sql` in the SQL editor; do not assume there is a migration ledger or blindly re-run old migrations. Inspect and reconcile the schema and ledger on a restored target before any production change.
2. Define a maintenance window and how to prevent all writes for the final backup and cutover, including from already-open browser tabs. If a later migration allows writes during cutover, it must document how to capture and replay them. A backup only covers writes through its snapshot time.
3. Follow the [Supabase CLI backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore). Export roles, schema and data (including relevant Auth data). Preserve `supabase_migrations` history separately if present, and keep the exact versioned application migrations. Capture configurations and Storage objects separately if used; a database dump does not contain them. Review the guide's extra restore steps for custom triggers on managed schemas such as `auth.users` and for Vault if used.
4. Restore the backup into a **fresh, isolated** Supabase recovery project with restricted access and no production email, webhooks or integrations. Compare row counts and stable checksums for `public.budget_store` and `public.company_store`, and validate Auth users and representative budget IDs/content. Rehearse login, invitation and rollback there. Record the outcome and recovery time before approving a release.
5. After applying a change in production, compare the pre/post checks and verify login, budget reading and new invitations before reopening writes. Maintain regular encrypted backups and repeat restore drills; a one-off dump is not a backup policy.

## Roll back migration 0002 (#65)

Migration `0002_account_isolation.sql` adds account metadata and an Auth provisioning trigger. It does not update `budget_store`, `company_store` or existing Auth rows. If the migration fails before commit, the database rolls back its changes. If a problem is found after commit (for example, new invitations fail), prefer the narrow rollback over restoring a historical snapshot.

- Before any later migration or feature uses these account IDs, rehearse `supabase/rollback/0002_account_isolation.sql` locally or in the isolated recovery project. It removes only the objects added by `0002`, leaves Auth users and the existing stores intact, and fails instead of cascading through unexpected dependent objects. Reconcile migration history if the forward migration was tracked by the CLI.
- If a later feature already references account IDs, **do not run this rollback**. Keep the application and database versions aligned and use that release's tested rollback plan. If recovery from a dump is necessary, restore to a fresh project first and reconcile writes made after the snapshot before redirecting production traffic. Do not overwrite the live database with an old dump.

## Rehearse the budget copy (0003 / #66)

`0003_versioned_budgets.sql` creates the destination and operator functions. Applying it **does not copy or change existing data**. The editor still uses `budget_store`. Only rehearse the copy on local fictional data or in the isolated recovery environment; never prefill the production destination while the old writer is active.

In the isolated database, use an operator session and the account UUID from `public.account_memberships`. Before copying, verification should show the uncopied rows as missing. After copying, matching counts and **zero missing, different and extra rows** are required. A second copy must return `0`:

```sql
select * from account_internal.verify_legacy_budgets('<account UUID>');
select account_internal.backfill_legacy_budgets('<account UUID>');
select * from account_internal.verify_legacy_budgets('<account UUID>');
```

The copy uses the legacy map key as the URL ID, preserves the JSON payload and records the old list order separately. Repeated or obsolete order entries are ignored. IDs not present in the order are appended in deterministic ID order. Keep the existing list ordering behavior when the editor switches: reconstruct the stored order from `legacy_position` for legacy hydration, then apply the editor's existing created-at and number sorting rules. The copy adds no creation or edit timestamps and does not migrate the active selection.

### Cutover checklist for #68

`0005_budget_cutover.sql` installs a per-account switch and both database write gates without activating any account. With the new app and its server secret configured on the **isolated** stack, rehearse a switch on a fresh fixture account (not one already filled by the earlier copy rehearsal):

```sql
begin;
set local lock_timeout = '5s';
select account_internal.cutover_budget_account('<account UUID>');
commit;
```

This copies and verifies the final snapshot under a lock that briefly drains legacy budget writers. At commit the versioned writer becomes available for that account and the legacy writer is permanently fenced by a database trigger; other accounts remain on the old writer. A failed operation rolls back the copy and the switch together. The old tab must reload; if it reports an unsaved change during a cutover, recover it from that tab before reloading. The new editor holds unsent or conflicting drafts in `sessionStorage` scoped to the signed-in user and account (same-tab reload only). Resolve a conflict by saving the draft as a copy or explicitly discarding it in favor of the saved version. Closing a tab is not a backup for drafts; download pending drafts if needed and handle the JSON as private data.

1. Pass the production release gate above. Have users save pending edits and close old tabs before the window; retain pending edits that cannot be saved and do not treat them as in the backup. Stop background writers. Fence writes to `budget_store` at the database, including writes from old tabs with valid sessions; a UI flag, a deployment or a table lock alone is not a permanent fence. Check privileged writers separately. Do not enable the new writer yet.
2. Verify the destination is empty for the account before the first production copy. Run the final copy and parity check in one transaction on the **latest source after the fence**, using a lock that prevents concurrent source writes while copying. This captures changes made since the rehearsal, including deletions, without merging stale rehearsal data. A failed copy, malformed source, or non-zero parity difference means abort; do not overwrite or delete destination rows to force parity. Verify both columns and queries in an isolated rehearsal before running the production procedure.
3. Switch reads and writes to the new service only after parity and access checks succeed; keep the old writer fenced. Smoke-test original budget links and list order on a migrated account. The old snapshot remains intact and read-only; it is not kept in sync after cutover.
4. If the transaction has not committed, roll it back and keep the existing store authoritative. After the switch commits, there is no automated return to the legacy writer. Keep the fence in place while investigating; a manual recovery to the old writer requires proving no versioned writes were accepted and rehearsing the recovery separately. The narrow `supabase/rollback/0003_versioned_budgets.sql` is for an **empty** destination only; it refuses to drop a populated table or cascade into later dependencies.
5. If the release fails **after** accepting new writes, stop both writers and preserve the new rows, versions, and available history. Do not reopen the stale legacy writer or restore over live data. Recover to a compatible service or reconcile all accepted changes (including deletes) into a recovery copy and verify parity before switching traffic. The #68 release must rehearse this recovery using the audit and concurrency mechanisms from #67.

## Exercise the versioned write service (0004 / #67)

`0004_budget_service.sql` adds the transactional write RPC, private audit rows, and versioned deletions. The editor uses it through `/api/budget-sync` only after `0005` activates its account. The server prefers `SUPABASE_BUDGET_SECRET_KEY` when set and otherwise uses `SUPABASE_SECRET_KEY`, the key supplied by the Vercel integration. The key must belong to the same Supabase project as the configured URL. For local testing, use **only the local stack's secret or legacy service-role key**. Never add a `NEXT_PUBLIC_` prefix; ordinary user reads still use their authenticated session.

Each intended write has an operation UUID. Reuse it with the unchanged payload on transport retries; use a new UUID for a new edit after reviewing a version conflict. A replay returns the original committed version, not a promise that it is still the latest. Deletes retain the ID and increment the version while hiding the row from user reads. Audit rows include before/after documents with internal and personal data; they are not accessible to browser or service-role table clients. Before deployment, decide retention and how to purge audit data and tombstone payloads without breaking recovery or reusing retired IDs.

For the local end-to-end rehearsal, use two independent connections with fictional data: keep the first transaction open after updating budget A, then try writing budget B in the same account from the second connection. B must not wait on A. An update to A based on A's old version must wait for the first commit and then report a conflict. Repeat the same operation UUID and verify there is only one successful audit row.

`supabase/rollback/0004_budget_service.sql` is a narrow schema rollback **before** the new service accepts any writes. It refuses to remove the RPC, audit table and deletion support if it finds committed audit rows or tombstones. After writes, follow the cutover recovery checklist instead.

## Check live refresh (0006 / #69)

Keep Realtime enabled in the local stack. Apply `0006` and cut over a fictional account before opening the same budget in two independent browser sessions. An edit saved in the first must appear in the second without reloading. Repeat while typing in an inline field in the second: the field must keep its draft, and committing it must show a conflict without changing the saved version. In the list, test creation and deletion from the other session.

For a reconnect rehearsal, stop only the disposable Realtime container (`docker stop supabase_realtime_presupuestador-local`), save an edit, then restart it (`docker start supabase_realtime_presupuestador-local`). The second editor should catch up without a reload. Try joining the first account's private `budget-changes:<account UUID>` topic with the second account's JWT; the join must be denied. Sign out or switch accounts and confirm the earlier account no longer updates the screen.

`budget_changed` messages are private hints containing only `id` and `version`; the browser fetches authorized documents from `/api/budget-sync`. The first join and each rejoin fetch the current snapshot instead of relying on message retention. Before deployment verify that private Database Broadcast is available in the target Supabase project.

## Check legacy budget proposals (0007 / #70)

This path remains available to review older proposals at `/proposals`, but is not part of the chat workflow. For direct writes and item recovery after `0008`, see the [assistant pilot](assistant-pilot.md).

Proposals are private to the account and actor that made them. They expire after 24 hours. An expired proposal cannot apply; expiry does not delete its data. Decide retention and cleanup for proposal documents and their review diffs before rollout. Keep confirmations out of assistant tools: review and confirmation are separate web requests.

On an isolated versioned account, open **Proposals** from the budget list. Prepare a proposal (a new budget name and VAT, or a rename of an existing budget), review the official and proposed values, then confirm or discard it. Review a proposal from a narrow viewport and verify that another account cannot see it.

To drive the same workflow by API, use the signed-in browser session to `POST /api/budget-proposals` with `action: "stage"` and a `proposal` containing `kind: "create"` or `kind: "update"` and `operations`. Updates also require `budgetId` and `baseVersion`. Mutations require the same-origin JSON request and `X-Budget-User` / `X-Budget-Account` headers from the current `/api/budget-sync` response. Use `GET /api/budget-proposals?id=<proposal UUID>` to review the saved diff, warnings and totals. No official budget is written during this step.

Send `action: "confirm"` with only the `proposalId` to apply the reviewed draft, or `action: "discard"` to close it without writing. Verify that repeating confirmation returns the same receipt and that a change to the official version requires a fresh review. Warnings for unquoted lines or pending VAT make totals provisional and block confirmation. The SQL check also covers cross-account access and rollback of an uncommitted confirmation.
