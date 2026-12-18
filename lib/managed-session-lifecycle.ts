import "server-only";

import { z } from "zod";
import { budgetRpcClient } from "./budget-service";

export const managedLifecycleEnabled = () => process.env.MANAGED_CHAT_LIFECYCLE === "1";
const providerId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const claims = z.array(z.object({ sessionId: providerId, token: z.uuid(), attempts: z.int().positive() })).max(4);
const turns = z.object({ data: z.array(z.object({ status: z.string(), subagent_id: z.string().nullish() })) });
const artifacts = z.object({ data: z.array(z.object({ id: providerId })).max(20), has_more: z.boolean().optional() });
const localCounts = z.object({ chats: z.int(), prices: z.int(), turns: z.int(), usage: z.int(), confirmations: z.int(), overdue: z.int() });
const terminal = new Set(["completed", "cancelled", "failed", "incomplete"]);

async function provider(path: string, method = "GET", body?: unknown) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("Provider unavailable");
  return fetch(`https://api.openai.com/v1/agents${path}`, { method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { Authorization: `Bearer ${key}`, "OpenAI-Beta": "agents=v1", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined });
}

async function removeSession(sessionId: string): Promise<boolean> {
  const session = `/sessions/${sessionId}`;
  const status = await provider(session);
  await status.body?.cancel();
  if (status.status === 404) return true;
  if (!status.ok) return false;

  const listed = await provider(`${session}/turns?limit=10&order=desc`);
  if (!listed.ok) { await listed.body?.cancel(); return false; }
  if (turns.parse(await listed.json()).data.some((turn) => !terminal.has(turn.status))) {
    const cancelled = await provider(`${session}/events`, "POST", { events: [{ type: "agent.session.input.cancel" }] });
    await cancelled.body?.cancel();
    // Acknowledgment is not a terminal state. The next lease checks actual provider turn status.
    return false;
  }

  const listedFiles = await provider(`${session}/artifacts?limit=4`);
  if (!listedFiles.ok) { await listedFiles.body?.cancel(); return false; }
  const published = artifacts.parse(await listedFiles.json());
  if (published.data.length || published.has_more) {
    await Promise.all(published.data.slice(0, 4).map(async ({ id }) => {
      const removed = await provider(`${session}/artifacts/${id}`, "DELETE");
      await removed.body?.cancel();
    }));
    return false; // Verify absence on a fresh listing before deleting the parent session.
  }

  const deleted = await provider(session, "DELETE");
  await deleted.body?.cancel();
  if (!deleted.ok && deleted.status !== 404) return false;
  const proof = await provider(session);
  await proof.body?.cancel();
  return proof.status === 404;
}

export async function maintainManagedSessions() {
  const rpc = budgetRpcClient();
  const pruned = await rpc.rpc("prune_assistant_local_history");
  if (pruned.error) throw pruned.error;
  const local = localCounts.parse(pruned.data);
  const claimed = await rpc.rpc("claim_managed_session_cleanup");
  if (claimed.error) throw claimed.error;
  const jobs = claims.parse(claimed.data);
  const outcomes = await Promise.all(jobs.map(async (job) => {
    let verified = false;
    try { verified = await removeSession(job.sessionId); } catch { /* Retry without recording provider bodies or IDs in logs. */ }
    const receipt = await rpc.rpc("settle_managed_session_cleanup", { p_session_id: job.sessionId, p_token: job.token, p_verified_missing: verified });
    return { verified: verified && !receipt.error && receipt.data === true, repeated: job.attempts >= 3 };
  }));
  const verified = outcomes.filter((outcome) => outcome.verified).length;
  return { claimed: jobs.length, verified, deferred: jobs.length-verified, repeated: outcomes.filter((outcome) => !outcome.verified && outcome.repeated).length, local };
}
