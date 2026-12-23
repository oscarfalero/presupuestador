export function isDraftId(id: string) {
  return id.length === 36 && /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id);
}

export function managedDraftHref(chatId: string, turnId: string) {
  return isDraftId(chatId) && isDraftId(turnId) ? `/budgets/draft/${chatId}/${turnId}` : null;
}
