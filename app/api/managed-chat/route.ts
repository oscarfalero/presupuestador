import { after } from "next/server";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { agentEvents } from "../../../lib/managed-agent-events.mjs";
import { AttachmentInputError } from "../../../lib/attachment-file";
import { managedChatFiles, managedMaxTotalBytes } from "../../../lib/managed-chat-files";
import { listManagedChats, managedChatAccess, managedChatEnabled, managedInput, readManagedChat, startManagedChat, streamManagedChat } from "../../../lib/managed-chat";
import { isSameOrigin } from "../../../lib/web-request";

export const maxDuration = 180;

const uuid = z.uuid();
const headers = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const publicEvent = z.object({ type: z.string(), item_id: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).optional(),
  content_index: z.number().int().nonnegative().optional(), delta: z.string().optional(), text: z.string().optional(),
  subagent_id: z.string().nullish(), turn: z.object({ subagent_id: z.string().nullish() }).optional() });

async function authorized(request: Request) {
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  if (!user.success || !account.success) return null;
  const scope = { userId: user.data, accountId: account.data };
  return await managedChatAccess(scope) ? scope : null;
}

function streamText(upstream: ReadableStream<Uint8Array>, abort: AbortController) {
  const source = agentEvents(upstream);
  const encoder = new TextEncoder();
  let length = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          const next = await source.next();
          if (next.done) break;
          const event = publicEvent.safeParse(next.value).data;
          if (!event) continue;
          if (event.turn?.subagent_id == null && ["agent.session.turn.completed", "agent.session.turn.failed", "agent.session.turn.cancelled",
            "agent.session.failed", "agent.session.environment.failed", "error"].includes(event.type)) break;
          if (event.subagent_id != null || !event.item_id || event.content_index === undefined) continue;
          const delta = event.type === "agent.session.turn.output_text.delta";
          const text = delta ? event.delta : event.type === "agent.session.turn.output_text.done" ? event.text : undefined;
          if (!text) continue;
          length += text.length;
          if (length > 50_000) break;
          controller.enqueue(encoder.encode(`${JSON.stringify({ part: `${event.item_id}:${event.content_index}`, delta, text })}\n`));
          return;
        }
      } catch { /* The independent chat reader reconciles terminal state. */ }
      await source.return(undefined).catch(() => undefined);
      controller.close();
    },
    cancel() { abort.abort(); void source.return(undefined).catch(() => undefined); },
  });
}

export async function GET(request: Request) {
  if (!managedChatEnabled()) return json({ status: "disabled" }, 404);
  try {
    const scope = await authorized(request);
    if (!scope) return json({ status: "forbidden" }, 403);
    const query = new URL(request.url).searchParams;
    const chat = query.get("chat");
    const stream = query.get("stream");
    if (chat === null && stream === null) return json({ chats: await listManagedChats(scope) });
    if (!chat || !uuid.safeParse(chat).success || (stream !== null && !uuid.safeParse(stream).success)) return json({ status: "invalid" }, 400);
    if (!stream) {
      const turns = await readManagedChat(scope, chat);
      return turns ? json({ turns }) : json({ status: "not_found" }, 404);
    }
    const abort = new AbortController();
    const response = await streamManagedChat(scope, chat, stream, AbortSignal.any([request.signal, abort.signal]));
    if (!response?.body) return json({ status: "not_found" }, 404);
    return new Response(streamText(response.body, abort), { headers: { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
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
    const files = await managedChatFiles(attachments as File[], parsed.data.turnId);
    const status = await startManagedChat(scope, parsed.data, files);
    // A configured recovery worker replaces this best-effort fallback.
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
    const codes = { existing: 202, started: 202, pending: 202, expired: 409, revision_conflict: 409, busy: 409, limited: 429, invalid: 400,
      forbidden: 403, not_found: 404, unavailable: 503 };
    return json({ status }, codes[status]);
  } catch (error) {
    if (error instanceof AttachmentInputError) return json({ status: error.status }, error.status === "too_large" ? 413 : 400);
    return json({ status: "unavailable" }, 503);
  }
}