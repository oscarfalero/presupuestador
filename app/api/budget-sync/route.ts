import { z } from "zod";
import { isSameOrigin } from "../../../lib/web-request";
import { InvalidBudgetMutation } from "../../../lib/budget-service-domain";
import { writeWebBudget } from "../../../lib/budget-service";
import { createAuthedServerClient } from "../../../lib/supabase-server";

const pageSize = 25;
const headers = { "Cache-Control": "private, no-store" };
const send = (payload: unknown, status = 200) => Response.json(payload, { status, headers });

export async function GET(request: Request) {
  try {
    const client = await createAuthedServerClient();
    const user = client && (await client.auth.getUser()).data.user;
    if (!client || !user) return send({ status: "forbidden" }, 403);
    const { data: account, error } = await client.from("accounts").select("id, versioned_budgets_enabled").maybeSingle();
    // Support existing deployments that have not installed the additive schema.
    if (error && !["PGRST205", "42P01", "42703"].includes(error.code)) throw error;
    if (!error && !account) return send({ status: "forbidden" }, 403);
    if (!account?.versioned_budgets_enabled) return send({ mode: "legacy", userId: user.id });
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    const after = url.searchParams.get("after");
    if ((id?.length ?? 0) > 255 || (after?.length ?? 0) > 255 || (id && after)) return send({}, 400);
    // Scope again at the database (RLS), and never use the privileged write key here.
    let query = client.from("budgets").select("id, version, legacy_position, document").eq("account_id", account.id);
    if (id) query = query.eq("id", id);
    if (after) query = query.gt("id", after);
    const { data, error: loadError } = await query.order("id").limit(id ? 1 : pageSize);
    if (loadError) throw loadError;
    const rows = [];
    let bytes = 0;
    const encoder = new TextEncoder();
    // Leave room under the deployment response limit even when documents are large.
    for (const row of data) {
      bytes += encoder.encode(JSON.stringify(row)).byteLength;
      if (bytes > 3_500_000) break;
      rows.push(row);
    }
    if (!rows.length && data.length) return send({ status: "unavailable" }, 413);
    return send({ mode: "versioned", userId: user.id, accountId: account.id, rows,
      after: !id && (data.length === pageSize || rows.length < data.length) ? rows.at(-1)?.id : null });
  } catch {
    return send({ status: "unavailable" }, 503);
  }
}

const scope = z.uuid();
const maxBytes = 2_500_000;

async function readJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidBudgetMutation("Missing body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return JSON.parse(text + decoder.decode()) as unknown;
    bytes += chunk.value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw new InvalidBudgetMutation("Body too large");
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request) ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return send({ status: "forbidden" }, 403);
  }
  const user = scope.safeParse(request.headers.get("x-budget-user"));
  const account = scope.safeParse(request.headers.get("x-budget-account"));
  if (!user.success || !account.success) return send({ status: "forbidden" }, 403);
  let body: unknown;
  try { body = await readJson(request); } catch { return send({ status: "invalid" }, 400); }
  try {
    const result = await writeWebBudget(body, { userId: user.data, accountId: account.data });
    return send(result, result.status === "applied" ? 200 : result.status === "forbidden" ? 403 : 409);
  } catch (error) {
    if (error instanceof InvalidBudgetMutation) return send({ status: "invalid" }, 400);
    return send({ status: "unavailable" }, 503);
  }
}
