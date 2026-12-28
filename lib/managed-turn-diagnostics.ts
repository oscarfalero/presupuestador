import "server-only";
import { z } from "zod";

const counter = z.number().int().nonnegative().nullable().catch(null).default(null);
const fields = ["session_budget_exceeded", "project_spend_limit_exceeded", "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded", "usage_limit_exceeded", "credit_balance_exhausted", "insufficient_quota",
  "max_output_tokens", "context_length_exceeded", "rate_limit_exceeded", "server_error", "server_overloaded",
  "server_is_overloaded", "invalid_request", "authentication_error", "sandbox_error", "internal_error"] as const;
const code = z.enum(fields);
const errorEnvelope = z.object({ error: z.object({ code: z.string() }) });

export function managedProviderError(payload: unknown) {
  const raw = errorEnvelope.safeParse(payload).data?.error.code;
  return raw === undefined ? null : code.safeParse(raw).data ?? "other";
}

const usage = z.object({ input_tokens: counter, output_tokens: counter,
  input_tokens_details: z.object({ cached_tokens: counter }).nullish().catch(null),
  output_tokens_details: z.object({ reasoning_tokens: counter }).nullish().catch(null) });
const turnShape = z.object({ status: z.string(), started_at: counter, completed_at: counter, usage: usage.nullish().catch(null) });
const spend = z.object({ spend_control: z.object({ limit: counter, consumed: counter }) });
const itemList = z.object({ has_more: z.literal(false), data: z.array(z.object({ type: z.string() })) });
const budgetReached = z.object({ status: z.literal("budget_reached") });
export const managedSessionBudgetReached = (payload: unknown) => budgetReached.safeParse(payload).success;

export type ManagedObservation = { providerTurn?: unknown; session?: unknown; items?: unknown;
  providerError?: ReturnType<typeof managedProviderError> };

export function logManagedTerminal(outcome: "completed" | "failed", failure: string | null, saved: boolean,
  elapsedMs: number | null, observation: ManagedObservation) {
  const turn = turnShape.safeParse(observation.providerTurn).data;
  const input = turn?.usage?.input_tokens ?? null;
  const cached = turn?.usage?.input_tokens_details?.cached_tokens ?? null;
  const started = turn?.started_at;
  const completed = turn?.completed_at;
  const spending = spend.safeParse(observation.session).data?.spend_control;
  const items = itemList.safeParse(observation.items).data?.data;
  const providerStatus = z.enum(["completed", "failed", "cancelled", "waiting"]).safeParse(turn?.status).data ?? null;
  console.info(JSON.stringify({ event: "managed_turn_terminal_v1", outcome, failure, saved,
    providerError: observation.providerError ?? managedProviderError(observation.providerTurn), providerStatus,
    elapsedMs, providerMs: started != null && completed != null && completed >= started ? (completed - started) * 1000 : null,
    inputTokens: input, cachedInputTokens: cached, uncachedInputTokens: input !== null && cached !== null && cached <= input ? input - cached : null,
    outputTokens: turn?.usage?.output_tokens ?? null, reasoningTokens: turn?.usage?.output_tokens_details?.reasoning_tokens ?? null,
    sessionLimitUsdCents: spending?.limit ?? null, sessionConsumedUsdCents: spending?.consumed ?? null,
    webSearchCalls: items?.filter(({ type }) => type === "web_search_call").length ?? null,
    functionCalls: items?.filter(({ type }) => type === "function_call").length ?? null,
    codeInterpreterCalls: items?.filter(({ type }) => type === "code_interpreter_call").length ?? null,
  }));
}
