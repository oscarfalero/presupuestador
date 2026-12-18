# Stop, clean up, and restore the managed assistant (#88)

This procedure is for an operator on a verified target. Rehearse on the isolated stack with fictitious accounts and documents. Do not enable the assistant for real originals until the release conditions below are signed off.

## Emergency stop

1. In a privileged Postgres session, after confirming the target project, run `select account_internal.set_assistant_paused(true);`. Commit immediately if using an explicit transaction. Confirm `select public.assistant_admission_open();` returns `false`. The stop takes an exclusive row lock and drains in-flight database assistant writes before acknowledgment. A write committed **before** the stop is not rolled back; no assistant write is allowed after acknowledgment for an older job, including after resume. Manual editing is unaffected.
2. **Keep the workers on**. The normal worker marks invalidated app jobs cancelled. The lifecycle worker retires every tracked provider session from before the stop (including idle ones), so no stopped session carries forward its remote history. Local completed replies and saved budgets are preserved until their normal retention policy. The provider may still be running while cancellation is pending. Do not confuse an accepted cancel event or a local cancelled status with provider terminal state.
3. Watch the lifecycle counts. A session is counted as verified only after the provider session lookup reports `404`; the worker cancels an active turn, checks its state again on a later pass, removes listed published artifacts, and deletes the session. A transient failure leaves the leased queue item pending. Check provider status using the original project and credential scope. A credential for a different project may also yield `404` and cannot verify deletion. Investigate deferred retries and overdue work; if needed, follow the provider cancellation instructions with the operator credentials. Do not expose provider IDs, tokens, or request bodies in logs or tickets.
4. After the incident is reviewed and no outstanding remote jobs remain, run `select account_internal.set_assistant_paused(false);`. Old jobs and retired sessions are not resumed. Users must start a new chat for retired sessions. Do not use a deploy flag alone as an emergency stop; turning off managed mode can otherwise expose the legacy assistant.

## First production pilot (text only)

Leave `MANAGED_CHAT_ORIGINALS` unset, so the managed admission route refuses uploads server-side and the chat does not offer a file picker. Do not enable the legacy attachment path. Set `BUDGET_ASSISTANT_ACCOUNTS` to the operator's versioned **account ID**, not a user ID, and keep the customer account out of that list. Use synthetic content only, including any budget already open when sending a message. Keep the database pause on until recovery and cleanup have been verified on a hosted scheduler and the OpenAI project key, spend controls and email alerts are configured. Do not reuse the development key by default. Allowing users to sign in by invitation is separate from admitting them to the agent.

Production uses the [managed assistant maintenance workflow](../.github/workflows/managed-assistant-maintenance.yml), scheduled every five minutes and manually runnable from `main`. Configure the same dedicated 32-byte hexadecimal `MANAGED_CHAT_RECOVERY_SECRET` in Vercel Production and GitHub Actions secrets. No Supabase or OpenAI key belongs in the workflow. Scheduled runs can be delayed; the open chat still polls directly. Verify both jobs manually and supervise scheduled run failures. Keep the workflow enabled and check its latest successful run before resuming the pilot. Do not use a database HTTP queue for the bearer secret unless you have verified its actual secret-reader permissions.

## Enable the supervised lifecycle worker on the isolated pilot

Apply `0019`–`0020` and run `supabase/checks/assistant_operations.sql`. Keep legacy attachment ingress and its extraction worker disabled if they are not separately covered by a Storage deletion policy. Configure `MANAGED_CHAT_LIFECYCLE=1`, the same dedicated recovery secret, and the trusted app origin for the machine route only. Keep the provider key in the server process, never in the worker script environment if it can be avoided. Run these as separate supervised processes:

```sh
node scripts/managed-chat-recovery.mjs --watch
node scripts/managed-chat-recovery.mjs --lifecycle --watch
```

The lifecycle call is authenticated independently of the managed-chat feature flag and continues during a database pause. It handles at most four provider sessions per pass and reports aggregate counts only. Alert on worker failure/missing heartbeat (e.g. five minutes), `repeated > 0`, or `local.overdue > 0`. Keep a dedicated provider pilot project with spend alerts and usage monitoring, and verify alert delivery with the operator before release. The app quota and USD 1.50 session target are not an invoice cap; OpenAI describes session spend checks as best effort, and separate price searches do not count toward that session target.

## Retention and what verification means

| Data | Current cleanup rule |
| --- | --- |
| Hosted session and published artifacts | Queue deletion after 24 hours from binding (separate from provider inactivity expiry), and sooner on stop, a retired active job, or local chat/account cascade. Re-read the provider session after deletion. |
| Hosted original files/checkpoints | The session and file listing became inaccessible by API in the isolated test. The app does not have a supported per-original purge or proof of physical erasure, checkpoint erasure, or backup erasure. No real originals until the provider policy is approved or a different ingestion design is used. |
| Local managed chat / filenames | 30 days since chat update. Delete the local chat and its associated turns/lookup rows without losing the queued ID needed for provider cleanup. |
| Local lookup receipts / legacy turns / aggregate admission rows | Lookup receipts: one day. Legacy turns: their persisted expiration (30 days). Aggregate admission counts: 30 days. Prune in bounded batches. |
| Local cleanup receipts | Keep only remote IDs and retry/verification state. After API verification, prune after 30 days when no chat references the ID. |
| Versioned budgets, audit, and legacy Storage | The worker does not delete these independently. They need separate retention policies. Neither deleting a chat nor cancelling a job deletes a saved budget. Do not expose the earlier extraction Storage path in a real pilot without implementing and rehearsing its object deletion policy. |

Provider session creation can be ambiguous if the response is lost before binding. Do not resend such a request automatically. Use the `metadata[admission]` exact filter in [OpenAI session management](https://developers.openai.com/api/docs/guides/agents-api/sessions/manage#find-sessions) with the corresponding local turn ID, check for all matches (visibility can lag), cancel and delete unbound matches, and verify their API absence. A cold hosted environment rejected a first upload outside create in rehearsal; initial originals still travel in session creation. This orphan workflow remains supervised, not an automatic erasure guarantee.

## Rehearsal and remaining release decisions

- Run `scripts/managed-chat-safety-check.mjs` as described in [the security review](managed-assistant-security-review.md). The nine live controls passed again after adding the operational fence. The SQL checks cover stopped and resumed writes, manual editing, tenant separation, lease retries, and cleanup surviving chat removal. A two-connection rehearsal on a restored database proved the stop waited for an existing shared writer lock before acknowledgment.
- With a disposable hosted session and synthetic inline original, observe a running turn, send cancel, confirm `cancelled`, delete, and re-read. The rehearsal returned `200` for deletion and `404` for both the subsequent session lookup and hosted file listing. This was an API-level check, not physical erasure. The worker's timeout/retry and artifact ordering were checked with mocked provider responses.
- The synthetic Postgres dump restored into a separate database with original owners and grants using the local administrative role. Compare counts and checksums for budgets, verify Auth and queue counts, and run the operations check on the restored target. The test matched 18 budgets (same version/document checksum), two Auth fixtures and 26 registered sessions. This does not rehearse a production Supabase restore or recover object bytes; use the [release gate](supabase-operations.md#production-release-gate-back-up-verify-then-migrate) before any deployment. Do not point a restore/rehearsal worker at a real provider project or reprocess its historical sessions.
- Still required: verify operational alerts and genuine project spend settings; review US residency, provider retention and the fate of originals/checkpoints; rehearse a production-like restore and make the go/no-go decision. Scope filtering and synthetic cases reduce risk but do not prove that every natural-language input respects intent. Continue testing direct and document-borne intent using synthetic fixtures only.
