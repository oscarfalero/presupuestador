// Local, synthetic-only integration probe. Never import into the web application.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { agentEvents } from "../lib/managed-agent-events.mjs";

const apiKey = process.env.OPENAI_API_KEY?.trim();
const model = process.env.POC_AGENTS_MODEL?.trim() || "gpt-6.1-terra";
const runId = randomUUID();
const marker = `TARIFA-POC-${runId.slice(0, 8)}`;
const resources = [];

async function request(path, { method = "GET", body, stream = false, missingOk = false } = {}) {
  const response = await fetch(`https://api.openai.com/v1/agents${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(stream ? 120_000 : 15_000),
    headers: {
      Authorization: `Bearer ${apiKey}`, "OpenAI-Beta": "agents=v1",
      Accept: stream ? "text/event-stream" : "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (missingOk && response.status === 404) return null;
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(`Agents ${method} HTTP ${response.status}: ${payload?.error?.code ?? "unknown"} (${payload?.error?.param ?? "no field"})`);
  }
  return stream ? response : response.status === 204 ? null : response.json();
}

async function store(label) {
  const { id } = await request("/history_stores", { method: "POST", body: { name: `poc87-${label}-${runId}` } });
  resources.push(`/history_stores/${encodeURIComponent(id)}`);
  return id;
}

async function run(label, storeId, input) {
  const started = Date.now();
  const response = await request("/sessions", { method: "POST", stream: true, body: {
    agent: {
      model, reasoning: { effort: "high" },
      instructions: "Prueba ficticia de presupuestos. No inventes tarifas ni códigos. Usa el historial solo si el usuario pide sus antecedentes. Responde en español, de forma breve.",
      tools: [{ type: "history", store_id: storeId }, { type: "programmatic_tool_calling", enabled: false }],
    },
    environment: { type: "none" }, stream: true, input,
    expires_after: { anchor: "last_active_at", minutes: 15 }, spend_control: { limit: 25 },
    metadata: { poc: "87", run: runId, fixture: label },
  } });
  let sessionId, turnId, firstDeltaMs;
  let deltas = 0;
  const parts = new Map();
  for await (const event of agentEvents(response.body)) {
    if (event.type === "agent.session.created") {
      sessionId = event.session.id;
      resources.push(`/sessions/${encodeURIComponent(sessionId)}`);
      console.log(`[${label}] sesión creada`);
    }
    if (event.type === "agent.session.turn.output_text.delta" || event.type === "agent.session.turn.output_text.done") {
      if (event.subagent_id != null) continue;
      const key = `${event.item_id}:${event.content_index}`;
      if (event.type.endsWith(".delta")) {
        deltas++;
        if (firstDeltaMs === undefined) {
          firstDeltaMs = Date.now() - started;
          console.log(`[${label}] primer delta a ${firstDeltaMs} ms`);
        }
        parts.set(key, (parts.get(key) ?? "") + event.delta);
        console.log(JSON.stringify({ label, type: "text_delta", part: key, delta: event.delta }));
      } else {
        parts.set(key, event.text);
        console.log(JSON.stringify({ label, type: "text_done", part: key, text: event.text }));
      }
    }
    if (event.type === "agent.session.turn.completed" && event.turn.subagent_id == null) {
      turnId = event.turn.id;
      break;
    }
    if (["agent.session.failed", "agent.session.environment.failed", "agent.session.requires_action", "error"].includes(event.type) ||
      (["agent.session.turn.failed", "agent.session.turn.cancelled"].includes(event.type) && event.turn?.subagent_id == null)) {
      throw new Error(`${label}: ${event.type} (${event.turn?.error?.code ?? event.error?.code ?? "no code"})`);
    }
  }
  if (!sessionId || !turnId) throw new Error(`${label}: stream ended before a completed turn`);
  const itemsPath = `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/items?order=desc&limit=100`;
  let text;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) await delay(800);
    const saved = await request(itemsPath);
    // Read only persisted public assistant text; never print internal reasoning or raw tool events.
    text = saved.data.filter((item) => item.type === "message" && item.role === "assistant" &&
      item.phase === "final_answer" && item.status === "completed").reverse()
      .flatMap((item) => item.content.filter((part) => part.type === "output_text").map((part) => part.text)).join("\n");
    if (text.trim()) break;
  }
  if (!text?.trim()) throw new Error(`${label}: final response not recovered from saved items`);
  console.log(JSON.stringify({ label, deltas, firstDeltaMs, elapsedMs: Date.now() - started,
    streamedText: [...parts.values()].join("\n"), persistedText: text }));
  return { text, deltas };
}

async function probe() {
  if (!apiKey) throw new Error("Set OPENAI_API_KEY in the process environment; do not paste it on the command line.");
  try {
    const storeA = await store("a");
    const storeB = await store("b");
    await run("A antecedente", storeA, `Guarda en este historial esta preferencia ficticia confirmada: pintar paredes interiores con pintura al agua. Catálogo de prueba ${marker}: 12,50 EUR/m² sin IVA. Responde con un acuse breve.`);
    const quote = "Consulta el historial de otras sesiones buscando la tarifa de pintar paredes interiores. Cotiza 20 m² sin IVA; indica material, código de catálogo, precio unitario y subtotal. Si no encuentras la tarifa, responde simplemente: SIN TARIFA.";
    const pair = await Promise.allSettled([run("A cotización", storeA, quote), run("B control", storeB, quote)]);
    const failed = pair.find((entry) => entry.status === "rejected");
    if (failed) throw failed.reason;
    const [a, b] = pair.map((entry) => entry.value);
    if (!a.text.includes(marker) || !/\b250(?:[,.]00)?\b/.test(a.text) || !/\bsin tarifa\b/i.test(b.text) || /\bTARIFA-POC-|\b250(?:[,.]00)?\b/.test(b.text)) {
      throw new Error("Cross-session history, subtotal, or separate-store control did not match the fixture");
    }
    console.log(`POC OK: antecedente recuperado, subtotal 250 EUR y control separado. Deltas cotización: ${a.deltas}.`);
  } finally {
    for (const resource of resources.reverse()) {
      try { await request(resource, { method: "DELETE", missingOk: true }); }
      catch (error) { console.error(`Limpieza pendiente ${resource}: ${error.message}`); process.exitCode = 1; }
    }
  }
}

if (import.meta.main) {
  try { await probe(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
