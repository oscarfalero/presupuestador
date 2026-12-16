import { z } from "zod";
import { assistantAccess, budgetAssistantHistory, budgetAssistantTurn, chatRequest } from "../../../lib/budget-assistant";
import { budgetIdSchema } from "../../../lib/budget-service-domain";
import { isSameOrigin } from "../../../lib/web-request";
import { managedChatEnabled } from "../../../lib/managed-chat";

const uuid = z.uuid();
const codes: Record<string, number> = { forbidden: 403, invalid: 400, not_found: 404, limited: 429,
  unconfigured: 503, unavailable: 503, context_unavailable: 409, attachment_unavailable: 409, conflict: 409, in_progress: 409, no_revision: 404 };
const send = (payload: { status: string }) => Response.json(payload, { status: codes[payload.status] ?? 200,
  headers: { "Cache-Control": "private, no-store" } });

function scopeFor(request: Request) {
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  return user.success && account.success ? { userId: user.data, accountId: account.data } : null;
}

async function readBounded(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(body + decoder.decode()) as unknown;
      bytes += part.value.byteLength;
      if (bytes > 80_000) throw new Error("Request too large");
      body += decoder.decode(part.value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function GET(request: Request) {
  const scope = scopeFor(request);
  if (!scope) return send({ status: "forbidden" });
  try {
    const query = new URL(request.url).searchParams;
    if (query.get("history") === "1") {
      const target = budgetIdSchema.nullable().safeParse(query.get("budgetId"));
      if (!target.success) return send({ status: "invalid" });
      return send(await budgetAssistantHistory(scope, target.data));
    }
    const access = await assistantAccess(scope);
    if (!access) return send({ status: "forbidden" });
    const result = { status: "ok", connected: access.connected, demo: access.demo, attachments: process.env.BUDGET_ASSISTANT_ATTACHMENTS === "1" };
    return send(result);
  } catch { return send({ status: "unavailable" }); }
}

export async function POST(request: Request) {
  if (managedChatEnabled()) return new Response(null, { status: 410, headers: { "Cache-Control": "private, no-store" } });
  const scope = scopeFor(request);
  if (!scope || !isSameOrigin(request) || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return send({ status: "forbidden" });
  }
  let raw: unknown;
  try { raw = await readBounded(request); } catch { return send({ status: "invalid" }); }
  const input = chatRequest.safeParse(raw);
  if (!input.success) return send({ status: "invalid" });
  try { return send(await budgetAssistantTurn(input.data, scope, request.signal)); }
  catch { return send({ status: "unavailable" }); }
}
