import "server-only";

import { z } from "zod";
import { budgetIdSchema } from "./budget-service-domain";
import { budgetRpcClient } from "./budget-service";
import type { BudgetScope } from "./sync-status";

const reply = z.strictObject({ status: z.literal("ok"), message: z.string().min(1).max(6000),
  budgetId: budgetIdSchema.optional(), version: z.number().int().positive().optional() });
export type AssistantSavedReply = z.infer<typeof reply>;
const savedTurn = z.strictObject({ requestId: z.uuid(), message: z.string().min(1).max(2000), reply });
export type AssistantSavedTurn = z.infer<typeof savedTurn>;
export type AssistantThread = { requestId: string; budgetId: string | null; attachmentId?: string; message: string; locale: "en" | "es" };
const claim = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("started"), lease: z.uuid() }),
  z.strictObject({ status: z.literal("replay"), reply }),
  z.strictObject({ status: z.enum(["forbidden", "invalid", "not_found", "conflict", "limited", "in_progress"]) }),
]);
const history = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), turns: z.array(savedTurn).max(20) }),
  z.strictObject({ status: z.enum(["forbidden", "not_found"]) }),
]);

const scopeArgs = (scope: BudgetScope) => ({ p_account_id: scope.accountId, p_actor_id: scope.userId });
const requestArgs = (input: AssistantThread) => ({ p_request_id: input.requestId, p_budget_id: input.budgetId,
  p_message: input.message, p_locale: input.locale, p_attachment_id: input.attachmentId ?? null });

export async function beginAssistantTurn(scope: BudgetScope, input: AssistantThread) {
  const { data, error } = await budgetRpcClient().rpc("begin_assistant_turn", { ...scopeArgs(scope), ...requestArgs(input) });
  if (error) throw error;
  return claim.parse(data);
}

export async function finishAssistantTurn(scope: BudgetScope, input: AssistantThread, lease: string, value: AssistantSavedReply | null) {
  const { data, error } = await budgetRpcClient().rpc("finish_assistant_turn", {
    ...scopeArgs(scope), ...requestArgs(input), p_lease: lease, p_reply: value === null ? null : reply.parse(value),
  });
  if (error) throw error;
  return data === true;
}

export async function readAssistantTurns(scope: BudgetScope, budgetId: string | null, limit = 20, includeDocuments = true) {
  const { data, error } = await budgetRpcClient().rpc("read_assistant_turns", {
    ...scopeArgs(scope), p_budget_id: budgetId, p_limit: limit, p_include_documents: includeDocuments,
  });
  if (error) throw error;
  return history.parse(data);
}