import { z } from "zod";
import { isSameOrigin } from "../../../lib/web-request";
import { InvalidBudgetMutation } from "../../../lib/budget-service-domain";
import { proposalRequest } from "../../../lib/budget-proposal-domain";
import { listWebBudgetProposals, manageWebBudgetProposal, stageWebBudgetProposal } from "../../../lib/budget-proposals";

const uuid = z.uuid();
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("stage"), proposal: proposalRequest }),
  z.strictObject({ action: z.literal("confirm"), proposalId: uuid }),
  z.strictObject({ action: z.literal("discard"), proposalId: uuid }),
]);
const codes: Record<string, number> = { forbidden: 403, not_found: 404, invalid: 400,
  expired: 410, conflict: 409, incomplete: 409, unavailable: 503 };
const send = (payload: { status: string }, status = codes[payload.status] ?? 200) =>
  Response.json(payload, { status, headers: { "Cache-Control": "private, no-store" } });

async function readJson(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return JSON.parse(body + decoder.decode()) as unknown;
      bytes += part.value.byteLength;
      if (bytes > 500_000) throw new Error("Request too large");
      body += decoder.decode(part.value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  const userHeader = request.headers.get("x-budget-user");
  const accountHeader = request.headers.get("x-budget-account");
  let scope: { userId: string; accountId: string } | undefined;
  if (userHeader !== null || accountHeader !== null) {
    const user = uuid.safeParse(userHeader);
    const account = uuid.safeParse(accountHeader);
    if (!user.success || !account.success) return send({ status: "forbidden" });
    scope = { userId: user.data, accountId: account.data };
  }
  try {
    if (id === null) return send(await listWebBudgetProposals(scope));
    const parsed = uuid.safeParse(id);
    if (!parsed.success) return send({ status: "invalid" });
    return send(await manageWebBudgetProposal(parsed.data, scope ? { action: "read", scope } : { action: "read" }));
  } catch { return send({ status: "unavailable" }); }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request) ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json") return send({ status: "forbidden" });
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  if (!user.success || !account.success) return send({ status: "forbidden" });
  const scope = { userId: user.data, accountId: account.data };
  let body: unknown;
  try { body = await readJson(request); } catch { return send({ status: "invalid" }); }
  const parsed = command.safeParse(body);
  if (!parsed.success) return send({ status: "invalid" });
  try {
    const action = parsed.data;
    if (action.action === "stage") {
      const result = await stageWebBudgetProposal(action.proposal, scope);
      return send(result, result.status === "pending" ? 201 : undefined);
    }
    const result = await manageWebBudgetProposal(action.proposalId, { action: action.action, scope });
    return send(result, action.action === "confirm" && result.status === "discarded" ? 409 : undefined);
  } catch (error) {
    return send({ status: error instanceof InvalidBudgetMutation ? "invalid" : "unavailable" });
  }
}
