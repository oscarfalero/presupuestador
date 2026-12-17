import "server-only";

import { z } from "zod";
import { budgetRpcClient } from "./budget-service";
import { readManagedChat } from "./managed-chat";

const claims = z.array(z.strictObject({ accountId: z.uuid(), userId: z.uuid(), chatId: z.uuid(), turnId: z.uuid(), token: z.uuid() })).max(4);

export async function recoverManagedChats() {
  const rpc = budgetRpcClient();
  const { data, error } = await rpc.rpc("claim_managed_agent_recovery", { p_limit: 4 });
  if (error) throw error;
  const jobs = claims.parse(data);
  const results = await Promise.all(jobs.map(async (job) => {
    let state: "checked" | "deferred" = "checked";
    try { await readManagedChat({ accountId: job.accountId, userId: job.userId }, job.chatId, job.turnId); }
    catch { state = "deferred"; }
    const { error: releaseError } = await rpc.rpc("release_managed_agent_recovery", { p_account_id: job.accountId,
      p_actor_id: job.userId, p_turn_id: job.turnId, p_token: job.token, p_delay_seconds: state === "deferred" ? 30 : 10 });
    // If release fails, the persisted lease makes the job eligible after its expiry.
    return releaseError ? "deferred" : state;
  }));
  return { claimed: jobs.length, deferred: results.filter((state) => state === "deferred").length };
}
