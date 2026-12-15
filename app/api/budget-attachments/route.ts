import { z } from "zod";
import { readAssistantAttachment, uploadAssistantAttachment } from "../../../lib/assistant-attachments";
import { AttachmentInputError, attachmentFilename, maxAttachmentBytes } from "../../../lib/attachment-file";
import { assistantAccess } from "../../../lib/budget-assistant";
import { isSameOrigin } from "../../../lib/web-request";

const uuid = z.uuid();
const codes: Record<string, number> = { forbidden: 403, not_found: 404, invalid: 400, too_large: 413,
  unsupported: 415, conflict: 409, missing_object: 503, unavailable: 503 };
const send = (payload: { status: string }, success = 200) => Response.json(payload, { status: codes[payload.status] ?? success,
  headers: { "Cache-Control": "private, no-store" } });

function scopeFor(request: Request) {
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  return user.success && account.success ? { userId: user.data, accountId: account.data } : null;
}

async function readFileBytes(request: Request) {
  if (Number(request.headers.get("content-length")) > maxAttachmentBytes) throw new AttachmentInputError("too_large");
  const reader = request.body?.getReader();
  if (!reader) throw new AttachmentInputError("invalid");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maxAttachmentBytes) throw new AttachmentInputError("too_large");
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  if (!length) throw new AttachmentInputError("invalid");
  return Buffer.concat(chunks, length);
}

export async function GET(request: Request) {
  const scope = scopeFor(request);
  if (!scope || process.env.BUDGET_ASSISTANT_ATTACHMENTS !== "1") return send({ status: "forbidden" });
  const url = new URL(request.url);
  const id = uuid.safeParse(url.searchParams.get("id"));
  if (!id.success) return send({ status: "invalid" });
  try {
    if (!await assistantAccess(scope)) return send({ status: "forbidden" });
    return send(await readAssistantAttachment(scope, id.data, url.searchParams.get("evidence") === "1"));
  } catch { return send({ status: "unavailable" }); }
}

export async function POST(request: Request) {
  const scope = scopeFor(request);
  if (!scope || process.env.BUDGET_ASSISTANT_ATTACHMENTS !== "1" || !isSameOrigin(request)) return send({ status: "forbidden" });
  const id = uuid.safeParse(request.headers.get("idempotency-key"));
  if (!id.success) return send({ status: "invalid" });
  try {
    if (!await assistantAccess(scope)) return send({ status: "forbidden" });
    const filename = attachmentFilename(request.headers.get("x-attachment-name"));
    return send(await uploadAssistantAttachment(scope, id.data, filename, await readFileBytes(request)), 202);
  } catch (error) {
    return send({ status: error instanceof AttachmentInputError ? error.status : "unavailable" });
  }
}
