import "server-only";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAccountContext } from "./account-context";
import { budgetIdSchema, prepareBudgetMutation } from "./budget-service-domain";
import { cloudConfig } from "./supabase";
import { createAuthedServerClient } from "./supabase-server";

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

/** Internal entry points only; callers never supply an audit channel. */
export function writeWebBudget(input: unknown, expected?: Scope) { return writeBudget(input, expected); }
export function writeAssistantBudget(input: unknown, expected: Scope, lease: string) { return writeBudget(input, expected, lease); }

async function writeBudget(input: unknown, expected?: Scope, lease?: string): Promise<BudgetWriteResult> {
  const context = await resolveAccountContext();
  if (!context || (expected && (expected.userId !== context.userId || expected.accountId !== context.accountId))) {
    return { status: "forbidden" };
  }
  const mutation = prepareBudgetMutation(input);
  if (lease && mutation.action === "delete") return { status: "invalid" };
  const args = {
    p_account_id: context.accountId,
    p_actor_id: context.userId,
    p_budget_id: mutation.budgetId,
    p_action: mutation.action,
    p_expected_version: mutation.action === "create" ? null : mutation.expectedVersion,
    p_document: mutation.action === "delete" ? null : mutation.document,
  };
  const client = budgetRpcClient();
  const { data, error } = lease ? await client.rpc("write_assistant_turn_budget", {
    ...args, p_request_id: mutation.operationId, p_lease: lease,
  }) : await client.rpc("write_budget_version", { ...args, p_channel: "web", p_operation_id: mutation.operationId });
  if (error) throw error;
  return writeResult.parse(data);
}

async function getWebReader() {
  const context = await resolveAccountContext();
  if (!context) return null;
  const client = await createAuthedServerClient();
  if (!client) return null;
  return { client, accountId: context.accountId };
}

/** Editor-only read; public exports must still call toClientBudget. */
export async function readWebBudget(id: string) {
  const budgetId = budgetIdSchema.parse(id);
  const reader = await getWebReader();
  if (!reader) return null;
  const { data, error } = await reader.client.from("budgets")
    .select("id, version, legacy_position, document")
    .eq("account_id", reader.accountId).eq("id", budgetId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Stable ID pagination; the editor can sort summaries with its existing display rules. */
export async function listWebBudgetSummaries(afterId?: string) {
  const cursor = afterId === undefined ? undefined : budgetIdSchema.parse(afterId);
  const reader = await getWebReader();
  if (!reader) return [];
  let query = reader.client.from("budgets")
    .select("id, version, legacy_position, name:document->>name, number:document->>number, created_at:document->>createdAt")
    .eq("account_id", reader.accountId).order("id").limit(50);
  if (cursor !== undefined) query = query.gt("id", cursor);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
