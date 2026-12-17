import "server-only";

import { budgetRpcClient } from "./budget-service";
import type { BudgetScope } from "./sync-status";

export async function assistantAdmissionOpen() {
  const { data, error } = await budgetRpcClient().rpc("assistant_admission_open");
  if (error) throw error;
  return data === true;
}

const turnArgs = (scope: BudgetScope, chat: string, turn: string) => ({ p_account_id: scope.accountId, p_actor_id: scope.userId, p_chat_id: chat, p_turn_id: turn });

export async function legacyTurnMayDispatch(scope: BudgetScope, id: string, lease: string) {
  const { data, error } = await budgetRpcClient().rpc("legacy_turn_may_dispatch", {
    p_account_id: scope.accountId, p_actor_id: scope.userId, p_request_id: id, p_lease: lease,
  });
  if (error) throw error;
  return data === true;
}

export async function managedTurnMayDispatch(scope: BudgetScope, chat: string, turn: string) {
  const { data, error } = await budgetRpcClient().rpc("managed_turn_may_dispatch", turnArgs(scope, chat, turn));
  if (error) throw error;
  return data === true;
}

export async function requestManagedCleanup(scope: BudgetScope, chat: string, turn: string) {
  const { error } = await budgetRpcClient().rpc("request_managed_turn_cleanup", turnArgs(scope, chat, turn));
  if (error) throw error;
}
