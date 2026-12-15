import type { prepareBudgetProposal } from "./budget-proposal-domain";

export type Review = ReturnType<typeof prepareBudgetProposal>["review"];
export type ProposalStatus = "pending" | "applied" | "discarded" | "conflict" | "expired";
export interface ProposalSummary {
  proposalId: string;
  title: string | null;
  baseVersion: number | null;
  status: ProposalStatus;
  createdAt: string;
}
export interface ProposalDetail extends Omit<ProposalSummary, "createdAt"> {
  budgetId: string;
  expiresAt: string;
  review: Review;
  version: number | null;
}
export interface ReviewField {
  entity: string;
  id: string;
  label?: string;
  field: string;
  before: unknown;
  after: unknown;
}

/** Present only changed fields of server-generated chapter/item rows. */
export function reviewFields(changes: Review["changes"]): ReviewField[] {
  return changes.flatMap((change): ReviewField[] => {
    const { entity, id, before, after } = change;
    if ("field" in change && change.field) return [{ entity, id, field: change.field, before, after }];
    const previous: Record<string, unknown> = before && typeof before === "object" ? { ...before } : {};
    const next: Record<string, unknown> = after && typeof after === "object" ? { ...after } : {};
    const label = [next.code, next.title ?? previous.title].filter((part) => typeof part === "string" && part).join(" ");
    return ["title", "description", "code", "um", "quantity", "price"].flatMap((field) =>
      previous[field] === next[field] || (previous[field] === undefined && next[field] === "") ? [] :
        [{ entity, id, label, field, before: previous[field], after: next[field] }]);
  });
}