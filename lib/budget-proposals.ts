import "server-only";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { type AccountContext, resolveAccountContext } from "./account-context";
import { prepareBudgetProposal, proposalRequest } from "./budget-proposal-domain";
import { cloudConfig } from "./supabase";
import { createAuthedServerClient } from "./supabase-server";

export type ProposalScope = Pick<AccountContext, "userId" | "accountId">;
const result = z.looseObject({ status: z.enum([
  "ok", "pending", "applied", "discarded", "conflict", "expired", "not_found", "forbidden", "invalid", "incomplete",
]) });

async function contextFor(scope?: ProposalScope) {
  const context = await resolveAccountContext();
  if (!context || (scope && (context.userId !== scope.userId || context.accountId !== scope.accountId))) return null;
  return context;
}

function proposalClient() {
  const config = cloudConfig();
  const secret = process.env.SUPABASE_BUDGET_SECRET_KEY;
  if (!config || !secret) throw new Error("Budget proposals are not configured");
  // Only for the scoped RPCs; saved budget reads always use the actor's RLS session.
  return createClient(config.url, secret, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });
}

/** A preparation entry point, not a way to confirm a proposal. */
export async function stageWebBudgetProposal(payload: unknown, scope: ProposalScope) {
  const context = await contextFor(scope);
  if (!context) return { status: "forbidden" as const };
  const parsed = proposalRequest.safeParse(payload);
  if (!parsed.success) return { status: "invalid" as const };
  const input = parsed.data;
  let saved: unknown;
  const budgetId = input.kind === "create" ? crypto.randomUUID() : input.budgetId;
  if (input.kind === "update") {
    const client = await createAuthedServerClient();
    if (!client) return { status: "forbidden" as const };
    const { data, error } = await client.from("budgets").select("version, document")
      .eq("account_id", context.accountId).eq("id", budgetId).maybeSingle();
    if (error) throw error;
    if (!data) return { status: "not_found" as const };
    if (data.version !== input.baseVersion) return { status: "conflict" as const };
    saved = data.document;
  }
  const { document, review } = prepareBudgetProposal(input, budgetId, saved);
  const { data, error } = await proposalClient().rpc("stage_budget_proposal", {
    p_account_id: context.accountId, p_actor_id: context.userId, p_budget_id: budgetId,
    p_base_version: input.kind === "update" ? input.baseVersion : null,
    p_operations: input.operations, p_document: document, p_review: review,
  });
  if (error) throw error;
  return result.parse(data);
}

export async function listWebBudgetProposals(scope?: ProposalScope) {
  const context = await contextFor(scope);
  if (!context) return { status: "forbidden" as const };
  const { data, error } = await proposalClient().rpc("list_budget_proposals", {
    p_account_id: context.accountId, p_actor_id: context.userId,
  });
  if (error) throw error;
  return result.parse(data);
}

/** Called by explicit web review actions only; don't expose to orchestration tools. */
export async function manageWebBudgetProposal(
  proposalId: string,
  command: { action: "read"; scope?: ProposalScope } | { action: "confirm" | "discard"; scope: ProposalScope },
) {
  const context = await contextFor(command.scope);
  if (!context) return { status: "forbidden" as const };
  const { data, error } = await proposalClient().rpc("manage_budget_proposal", {
    p_account_id: context.accountId, p_actor_id: context.userId, p_proposal_id: proposalId, p_action: command.action,
  });
  if (error) throw error;
  return result.parse(data);
}
