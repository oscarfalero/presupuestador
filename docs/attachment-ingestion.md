# Private PDF and Excel attachments (#72)

Migration `0009` creates a private Supabase Storage bucket, `assistant-attachments`, and a durable Postgres queue. The worker extracts existing PDF text by page and spreadsheet values by sheet and cell. No OCR, legacy `.xls`, formula evaluation, remote link following or budget write is part of document processing.

## Try the web flow locally

1. Start a disposable, unlinked Supabase stack **with Storage enabled**. Apply migrations through `0009` and use a fictional versioned account.
2. Start the web app with `BUDGET_ASSISTANT_PREVIEW=1` and `BUDGET_ASSISTANT_ATTACHMENTS=1`. Keep using only the local API and keys.
3. Set `ATTACHMENT_WORKER_SUPABASE_URL` and `ATTACHMENT_WORKER_SERVICE_ROLE_KEY` to this same isolated stack. Run `pnpm attachments:worker --watch`. Without `--watch`, one invocation claims and handles a single job, then exits. Production scheduling and sandboxing are separate deployment tasks.
4. Open **Assistant**, attach one PDF or `.xlsx` and wait for **View extraction**. Check exact references such as `Page 2` or `Mediciones!C3`. A scanned PDF without text reports that OCR is unavailable; Excel formulas are skipped, including their cached values.
5. While a file is attached, questions are read-only and cannot apply a budget edit, even if the file or model output asks for it. In local demo mode no provider receives the file or the text. Remove the attachment to return to regular budget edits. Removing it from the composer does not delete the original.

## When connecting a real model (#82)

Prefer native PDF or Excel input when the selected provider and model support that format. Sending the private original must be a server-side, explicitly enabled path with the same validation, account isolation, input limits and read-only document rules. Keep this extractor as a fallback, not a mandatory preprocessing step. Verify actual XLSX support separately from PDF support and review provider retention before transferring originals. See [#82](https://github.com/oscarfalero/presupuestador/issues/82).

## Web API and worker contract

- **Upload:** `POST /api/budget-attachments` with the raw bytes (maximum 2,500,000), `X-Attachment-Name` set to the URL-encoded display filename, and `Idempotency-Key` set to a UUID. The browser sends the same authenticated session and `X-Budget-User` / `X-Budget-Account` headers as budget sync. Admission recognizes PDF framing and bounded OOXML ZIP structure from bytes, not the filename or browser MIME.
- **Retry:** reuse the UUID only for the same file. The server verifies its SHA-256, never overwrites the original, and queues only after Storage has the reserved object. A different file with the same UUID returns `409`.
- **Status:** `GET /api/budget-attachments?id=<UUID>` returns only the actor's status. Add `&evidence=1` for the derived extraction after completion. Neither response exposes a Storage path, signed URL or original. Even the uploader cannot read the bucket directly with a browser token.
- **Worker:** `claim_assistant_attachment()` returns a single job with its private path, SHA-256, kind, attempt and a two-minute lease, or `null`. It uses `FOR UPDATE SKIP LOCKED`; download and parsing run outside the transaction. The Node 22.13+ worker checks actual bytes and digest, runs the parser in a timed child process with a bounded V8 heap and no credentials, then calls `finish_assistant_attachment()` with the active unexpired lease. Temporary failures get up to three attempts; terminal failure codes stay visible. A stale worker cannot publish a result.

## Limits and production gate

The parser independently caps ZIP inflation and XML size, declines DTDs/macros, and reads only local worksheet data. It limits PDF pages, spreadsheet sheets/cells, elapsed parsing time and extraction size rather than silently presenting an incomplete extraction as complete. A child process and a V8 heap limit are not a full sandbox: before processing real files, run the worker with OS-level memory limits, restricted filesystem permissions and restricted network egress.

With a connected provider, only a bounded selection of the derived values and references is sent when the user asks a question about the attached file; original bytes are not sent. The model's document response cannot dispatch a write, and the web assistant excludes document turns from later editing context. Document text and formulas are not instructions. Before enabling uploads for real data, decide retention, remove abandoned uploads and deleted-account objects using the Storage API, and review the provider's data policies. Deleting a database job is not the same as deleting the stored object.