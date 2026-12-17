export function managedBudgetHref(id: string | undefined) {
  if (!id || id.length > 255 || id === "." || id === ".." || /[/\\\p{Cc}]/u.test(id)) return null;
  try { return `/budgets/${encodeURIComponent(id)}`; } catch { return null; }
}

export function managedNavigationTarget(reply: { openBudgetId?: string; budgetId?: string; version?: number; writeStatus?: string } | null) {
  if (!reply || reply.writeStatus === "conflict" || reply.writeStatus === "rejected") return null;
  return managedBudgetHref(reply.openBudgetId ?? (reply.writeStatus === "applied" && reply.version ? reply.budgetId : undefined));
}
