import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { attachmentMime, detectAttachment } from "./attachment-file";
import { attachmentEvidence } from "./attachment-evidence";
import { budgetRpcClient } from "./budget-service";
import type { BudgetScope } from "./sync-status";

const bucket = "assistant-attachments";
const status = z.enum(["uploading", "queued", "processing", "retry", "completed", "failed", "forbidden", "not_found", "invalid", "conflict", "missing_object"]);
const reserved = z.object({ status, id: z.uuid().optional(), path: z.string().optional() });
const result = z.object({ status, id: z.uuid().optional(), filename: z.string().optional(),
  kind: z.enum(["pdf", "xlsx"]).optional(), errorCode: z.string().nullable().optional(), evidence: attachmentEvidence.optional() });

const rpcScope = ({ accountId, userId }: BudgetScope) => ({ p_account_id: accountId, p_actor_id: userId });

/** Authenticated web boundary validates pilot access before calling. The RPCs
 * also check current membership; no account or Storage path comes from a form. */
export async function uploadAssistantAttachment(scope: BudgetScope, requestId: string, filename: string, bytes: Buffer) {
  const kind = detectAttachment(bytes);
  const client = budgetRpcClient();
  const { data, error } = await client.rpc("reserve_assistant_attachment", { ...rpcScope(scope), p_request_id: requestId,
    p_filename: filename, p_kind: kind, p_size_bytes: bytes.byteLength, p_digest: createHash("sha256").update(bytes).digest("hex") });
  if (error) throw error;
  const reservation = reserved.parse(data);
  if (reservation.status !== "uploading") return { status: reservation.status, id: reservation.id };
  if (!reservation.path || !reservation.id) throw new Error("Missing attachment reservation");

  // Do not upsert. If this succeeds but its reply is lost, the next request can
  // seal the same object. SQL verifies the reserved path and size before queuing.
  const upload = await client.storage.from(bucket).upload(reservation.path, bytes, { upsert: false, contentType: attachmentMime[kind] });
  const sealed = await client.rpc("seal_assistant_attachment", { ...rpcScope(scope), p_id: reservation.id });
  if (sealed.error) throw sealed.error;
  const response = result.parse(sealed.data);
  if (response.status === "missing_object" && upload.error) return { status: "unavailable" as const };
  return response;
}

export async function readAssistantAttachment(scope: BudgetScope, id: string, includeEvidence = false) {
  const { data, error } = await budgetRpcClient().rpc("read_assistant_attachment", { ...rpcScope(scope), p_id: id, p_include_evidence: includeEvidence });
  if (error) throw error;
  return result.parse(data);
}
