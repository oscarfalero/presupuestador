import "server-only";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAccountContext } from "./account-context";
import { prepareBudgetMutation } from "./budget-service-domain";
import { cloudConfig } from "./supabase";

const writeResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("applied"), version: z.number().int().positive(), replayed: z.boolean() }),
  z.object({ status: z.literal("conflict"), currentVersion: z.number().int().positive().nullable() }),
  z.object({ status: z.literal("idempotency_conflict") }),
  z.object({ status: z.literal("not_found") }),
  z.object({ status: z.literal("forbidden") }),
  z.object({ status: z.literal("invalid") }),
]);

export type BudgetWriteResult = z.infer<typeof writeResult>;

type Scope = { userId: string; accountId: string };

export function budgetRpcClient() {
  const config = cloudConfig();
  const secret = process.env.SUPABASE_BUDGET_SECRET_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim();
  if (!config || !secret) throw new Error("Versioned budget writes are not configured");
  return createClient(config.url, secret, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

/** Internal entry point; callers never supply an audit channel. */
export async function writeWebBudget(input: unknown, expected?: Scope): Promise<BudgetWriteResult> {
  const context = await resolveAccountContext();
  if (!context || (expected && (expected.userId !== context.userId || expected.accountId !== context.accountId))) {
    return { status: "forbidden" };
  }
  const mutation = prepareBudgetMutation(input);
  const args = {
    p_account_id: context.accountId,
    p_actor_id: context.userId,
    p_budget_id: mutation.budgetId,
    p_action: mutation.action,
    p_expected_version: mutation.action === "create" ? null : mutation.expectedVersion,
    p_document: mutation.action === "delete" ? null : mutation.document,
  };
  const client = budgetRpcClient();
  const { data, error } = await client.rpc("write_budget_version", {
    ...args, p_channel: "web", p_operation_id: mutation.operationId,
  });
  if (error) throw error;
  return writeResult.parse(data);
}
