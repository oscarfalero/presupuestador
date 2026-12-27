import { z } from "zod";
import { resolveAccountContext } from "../../../lib/account-context";
import { budgetRpcClient } from "../../../lib/budget-service";
import { budgetIdSchema } from "../../../lib/budget-service-domain";
import { isSameOrigin } from "../../../lib/web-request";

const headers = { "Cache-Control": "private, no-store" };
const send = (payload: unknown, status = 200) => Response.json(payload, { status, headers });
const failure = z.object({ status: z.enum(["conflict", "idempotency_conflict", "not_found", "invalid", "forbidden"]) });
const statusCodes = { conflict: 409, not_found: 404, invalid: 400, forbidden: 403 };
const reject = (status: keyof typeof statusCodes) => send({ status }, statusCodes[status]);
const uuid = z.uuid().transform((value) => value.toLowerCase());
const version = z.number().int().positive();
const cursor = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(version);
const restore = z.strictObject({ id: budgetIdSchema, sourceVersion: version, expectedVersion: version, operationId: uuid });
const applied = z.object({ status: z.literal("applied"), version });
const history = z.object({
  versions: z.array(z.object({ version, createdAt: z.string().nullable(), channel: z.enum(["web", "assistant", "legacy"]) })),
  currentVersion: version,
  nextBefore: version.nullable(),
});

async function scopedContext(request: Request) {
  const user = uuid.safeParse(request.headers.get("x-budget-user"));
  const account = uuid.safeParse(request.headers.get("x-budget-account"));
  if (!user.success || !account.success) return null;
  const context = await resolveAccountContext();
  return context?.userId === user.data && context.accountId === account.data ? context : null;
}

function sendResult(data: unknown, schema: typeof applied | typeof history) {
  const result = failure.safeParse(data);
  if (result.success) {
    const { status } = result.data;
    return reject(status === "idempotency_conflict" ? "conflict" : status);
  }
  return send(schema.parse(data));
}

export async function GET(request: Request) {
  try {
    const context = await scopedContext(request);
    if (!context) return reject("forbidden");
    const params = new URL(request.url).searchParams;
    const id = budgetIdSchema.safeParse(params.get("id"));
    const before = cursor.nullable().safeParse(params.get("before"));
    if (!id.success || !before.success || params.getAll("id").length !== 1 || params.getAll("before").length > 1) {
      return reject("invalid");
    }
    const { data, error } = await budgetRpcClient().rpc("read_budget_versions", {
      p_account_id: context.accountId, p_actor_id: context.userId, p_budget_id: id.data, p_before: before.data,
    });
    if (error) throw error;
    return sendResult(data, history);
  } catch {
    return send({ status: "unavailable" }, 503);
  }
}

async function readJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode()) as unknown;
    bytes += value.byteLength;
    if (bytes > 8192) {
      await reader.cancel();
      throw new Error("Body too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request) || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return reject("forbidden");
  }
  try {
    const context = await scopedContext(request);
    if (!context) return reject("forbidden");
    let body: unknown;
    try { body = await readJson(request); } catch { return reject("invalid"); }
    const parsed = restore.safeParse(body);
    if (!parsed.success) return reject("invalid");
    const { id, sourceVersion, expectedVersion, operationId } = parsed.data;
    const { data, error } = await budgetRpcClient().rpc("restore_budget_version", {
      p_account_id: context.accountId, p_actor_id: context.userId, p_budget_id: id,
      p_source_version: sourceVersion, p_expected_version: expectedVersion, p_operation_id: operationId,
    });
    if (error) throw error;
    return sendResult(data, applied);
  } catch {
    return send({ status: "unavailable" }, 503);
  }
}
