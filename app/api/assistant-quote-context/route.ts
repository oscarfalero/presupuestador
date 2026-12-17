import { resolveAccountContext } from "../../../lib/account-context";
import { assistantQuoteContextEnabled, listQuoteContext, updateQuoteContext } from "../../../lib/assistant-quote-context";
import { quoteContextMutation } from "../../../lib/assistant-quote-context-domain";
import { isSameOrigin } from "../../../lib/web-request";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET() {
  if (!assistantQuoteContextEnabled()) return json({ status: "disabled" }, 404);
  try {
    const scope = await resolveAccountContext();
    if (!scope) return json({ status: "forbidden" }, 403);
    const result = await listQuoteContext(scope);
    return json(result, result.status === "ok" ? 200 : 403);
  } catch { return json({ status: "unavailable" }, 503); }
}

export async function POST(request: Request) {
  if (!assistantQuoteContextEnabled()) return json({ status: "disabled" }, 404);
  if (!isSameOrigin(request)) return json({ status: "forbidden" }, 403);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" || !request.body) return json({ status: "invalid" }, 400);
  try {
    const scope = await resolveAccountContext();
    if (!scope) return json({ status: "forbidden" }, 403);
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let body = "";
    let bytes = 0;
    let parsed: unknown;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 2048) return json({ status: "too_large" }, 413);
        body += decoder.decode(part.value, { stream: true });
      }
      parsed = JSON.parse(body + decoder.decode());
    } catch { return json({ status: "invalid" }, 400); }
    finally { void reader.cancel().catch(() => undefined); }
    const input = quoteContextMutation.safeParse(parsed);
    if (!input.success) return json({ status: "invalid" }, 400);
    const result = await updateQuoteContext(scope, input.data);
    return json(result, { saved: 200, conflict: 409, forbidden: 403, invalid: 400 }[result.status]);
  } catch { return json({ status: "unavailable" }, 503); }
}