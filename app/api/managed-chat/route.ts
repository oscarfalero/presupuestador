import { after } from "next/server";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { AttachmentInputError } from "../../../lib/attachment-file";
import { managedChatFiles, managedMaxTotalBytes } from "../../../lib/managed-chat-files";
import { listManagedChats, managedChatAccess, managedChatEnabled, managedInput, readManagedChat, readManagedOriginalsDraft, startManagedChat } from "../../../lib/managed-chat";
import { managedOriginalsQaEnabled } from "../../../lib/managed-originals-policy";
import { isExplicitCodeRequest } from "../../../lib/managed-chat-scope";
import { isSameOrigin } from "../../../lib/web-request";

export const maxDuration = 180;

const uuid = z.uuid();
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

async function authorized(request: Request) {
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  if (!user.success || !account.success) return null;
  const scope = { userId: user.data, accountId: account.data };
  return await managedChatAccess(scope) ? scope : null;
}

export async function GET(request: Request) {
  if (!managedChatEnabled()) return json({ status: "disabled" }, 404);
  try {
    const scope = await authorized(request);
    if (!scope) return json({ status: "forbidden" }, 403);
    const query = new URL(request.url).searchParams;
    const chat = query.get("chat");
    // A cached client may still ask for deltas. Never proxy unvalidated provider text.
    if (query.has("stream")) return json({ status: "stream_unavailable" }, 410);
    const draftId = query.get("draft");
    if (draftId !== null) {
      if (!uuid.safeParse(chat).success || !uuid.safeParse(draftId).success || chat === null) return json({ status: "invalid" }, 400);
      if (!managedOriginalsQaEnabled(scope.accountId)) return json({ status: "not_found" }, 404);
      const draft = await readManagedOriginalsDraft(scope, chat, draftId);
      return draft ? json({ draft }) : json({ status: "not_found" }, 404);
    }
    if (chat === null) {
      const attachments = managedOriginalsQaEnabled(scope.accountId);
      return json({ chats: await listManagedChats(scope), attachments, ...(attachments ? { attachmentsNewChatOnly: true } : {}) });
    }
    if (!uuid.safeParse(chat).success) return json({ status: "invalid" }, 400);
    const turns = await readManagedChat(scope, chat);
    return turns ? json({ turns }) : json({ status: "not_found" }, 404);
  } catch { return json({ status: "unavailable" }, 503); }
}

export async function POST(request: Request) {
  if (!managedChatEnabled()) return json({ status: "disabled" }, 404);
  const type = request.headers.get("content-type");
  if (!isSameOrigin(request) || !type?.startsWith("multipart/form-data;") || !request.body) return json({ status: "forbidden" }, 403);
  try {
    const scope = await authorized(request);
    if (!scope) return json({ status: "forbidden" }, 403);
    let total = 0;
    const capped = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > managedMaxTotalBytes + 24_000) throw new AttachmentInputError("too_large");
      controller.enqueue(chunk);
    } }));
    let form: FormData;
    try { form = await new Response(capped, { headers: { "Content-Type": type } }).formData(); }
    catch (error) { return total > managedMaxTotalBytes + 24_000 || error instanceof AttachmentInputError ? json({ status: "too_large" }, 413) : json({ status: "invalid" }, 400); }
    const parsed = managedInput.safeParse({ chatId: form.get("chatId"), turnId: form.get("turnId"), message: form.get("message"),
      locale: form.get("locale"), budgetId: form.get("budgetId") || null, replaceTurnId: form.get("replaceTurnId") ?? undefined });
    const attachments = form.getAll("files");
    if (!parsed.success || (parsed.data.replaceTurnId && attachments.length) || attachments.some((file) => typeof file === "string")) return json({ status: "invalid" }, 400);
    if (isExplicitCodeRequest(parsed.data.message)) return json({ status: "outside_scope" }, 422);
    if (attachments.length && !managedOriginalsQaEnabled(scope.accountId)) return json({ status: "attachments_disabled" }, 403);
    const files = await managedChatFiles(attachments as File[], parsed.data.turnId);
    const status = await startManagedChat(scope, parsed.data, files);
    if ((status === "started" || status === "pending") && (process.env.MANAGED_CHAT_RECOVERY_SECRET?.trim().length ?? 0) < 32) {
      const { chatId, turnId } = parsed.data;
      after(async () => {
        // Bounded server-side reconciliation; an interrupted invocation can be recovered when the chat is reopened.
        const deadline = Date.now() + 85_000;
        while (Date.now() < deadline) {
          await delay(4000);
          try {
            const turns = await readManagedChat(scope, chatId, turnId);
            if (!turns?.some((turn) => turn.id === turnId && turn.state === "pending")) return;
          } catch { /* Transient provider failure: retry within the time budget. */ }
        }
      });
    }
    const codes = { existing: 202, started: 202, pending: 202, expired: 409, attachments_new_chat: 409, revision_conflict: 409, busy: 409, limited: 429, invalid: 400,
      forbidden: 403, not_found: 404, unavailable: 503 };
    return json({ status }, codes[status]);
  } catch (error) {
    if (error instanceof AttachmentInputError) return json({ status: error.status }, error.status === "too_large" ? 413 : 400);
    return json({ status: "unavailable" }, 503);
  }
}