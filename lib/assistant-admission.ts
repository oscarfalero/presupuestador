import "server-only";

export function isAssistantAccountInvited(accountId: string) {
  return (process.env.BUDGET_ASSISTANT_ACCOUNTS ?? "").split(",").some((id) => id.trim() === accountId);
}
