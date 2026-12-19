import "server-only";

export function accountIsListed(accountId: string, accounts: string | undefined) {
  return accountId !== "" && (accounts ?? "").split(",").some((id) => id.trim() === accountId);
}

export function isAssistantAccountInvited(accountId: string) {
  return accountIsListed(accountId, process.env.BUDGET_ASSISTANT_ACCOUNTS);
}
