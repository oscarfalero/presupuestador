import { createHash, timingSafeEqual } from "node:crypto";
import { managedChatEnabled } from "@/lib/managed-chat";
import { recoverManagedChats } from "@/lib/managed-chat-recovery";
import { maintainManagedSessions, managedLifecycleEnabled } from "@/lib/managed-session-lifecycle";

export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const digest = (value: string) => createHash("sha256").update(value).digest();

// Machine endpoint; no browser cookies and no user-supplied job IDs or scope.
export async function POST(request: Request) {
  const secret = process.env.MANAGED_CHAT_RECOVERY_SECRET?.trim();
  const lifecycle = new URL(request.url).searchParams.get("lifecycle") === "1";
  if (!(lifecycle ? managedLifecycleEnabled() : managedChatEnabled()) || !secret || secret.length < 32) return new Response(null, { status: 404, headers });
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return new Response(null, { status: 403, headers });
  }
  try { return Response.json(lifecycle ? await maintainManagedSessions() : await recoverManagedChats(), { headers }); }
  catch { return Response.json({ status: "unavailable" }, { status: 503, headers }); }
}
