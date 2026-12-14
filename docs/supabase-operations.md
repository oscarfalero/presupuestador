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
```

`db reset` discards local data. Do not add a remote flag or connect a development checkout to production. The SQL checks use two test identities and roll back their fixtures. For an end-to-end check, also use each signed-in test user's own session against the local Data API: each can read their own account and membership, but querying the other account ID returns no rows and attempting to change a membership fails.

## Production release gate: back up, verify, then migrate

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
