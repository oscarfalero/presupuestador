import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readManagedChat, startManagedChat } from "./managed-chat";
import { recoverManagedChats } from "./managed-chat-recovery";
import { createBudget, type Budget } from "./budget-types";
import { marketPriceTool } from "./managed-market-prices";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./budget-service", () => ({ budgetRpcClient: () => ({ rpc }) }));
const scope = { accountId: "a0000000-0000-4000-8000-000000000092", userId: "b0000000-0000-4000-8000-000000000092" };
const chat = "c0000000-0000-4000-8000-000000000092";
const turn = "d0000000-0000-4000-8000-000000000092";
const token = "e0000000-0000-4000-8000-000000000092";
const provider = vi.fn();
const session = (tools: { type: string; name?: string }[] = []) => Response.json({ id: "session", environment: { id: "environment" }, agent: { tools } });
const retiredTool = { type: "function", name: "look_up_public_material_price" };
const pending = () => ({ id: turn, locale: "es", budget_id: null, budget_version: null, provider_previous_turn: "prior",
  created_at: new Date().toISOString(), state: "pending", reply: null as { message: unknown } | null,
  failure_code: null as string | null, message: "Prepara un presupuesto", files: [] });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", provider);
  vi.stubEnv("OPENAI_API_KEY", "fake-unit-test-key");
  vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", scope.accountId);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function mockTurn(extra: Record<string, unknown> = {}, mayDispatch = true, restore?: { document: Budget; item: Budget["items"][number] }, hasOriginals = false) {
  let row = { ...pending(), ...extra };
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "managed_turn_may_dispatch") return { data: mayDispatch };
    if (restore && name === "read_managed_agent_recovery_budget") return { data: { status: "ok", document: restore.document } };
    if (restore && name === "read_assistant_item_revision") return { data: { status: "found", version: 1, item: restore.item } };
    if (name === "request_managed_turn_cleanup") return { data: true };
    if (name === "claim_managed_agent_revision_dispatch") return { data: token };
    if (name === "read_managed_company_preference") return { data: { status: "ok", text: null } };
    if (name === "claim_managed_agent_recovery") return { data: [{ ...scope, chatId: chat, turnId: turn, token }] };
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId: "session", environmentId: "environment", hasOriginals, turns: [row] } };
    if (name === "fail_managed_agent_turn") {
      row = { ...row, state: "failed", failure_code: String(args.p_failure_code) };
      return { data: true };
    }
    if (name === "ack_managed_agent_submission") return { data: true };
    if (name === "finish_managed_original_edit") {
      row = { ...row, state: "completed", reply: { message: args.p_message, budgetId: args.p_budget_id, version: 3, writeStatus: "applied" } as { message: unknown } };
      return { data: { status: "applied", budgetId: args.p_budget_id, version: 3 } };
    }
    if (name === "finish_managed_agent_turn") {
      row = { ...row, state: "completed", reply: { message: args.p_message } };
      return { data: true };
    }
    if (name === "release_managed_agent_recovery") return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
}

it.each([undefined, token])("blocks new and revised turns during a global pause (replacing %s)", async (replaceTurnId) => {
  rpc.mockResolvedValueOnce({ data: false });
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Pintar paredes", replaceTurnId }, [])).resolves.toBe("unavailable");
  expect(rpc.mock.calls).toEqual([["assistant_admission_open"]]);
  expect(provider).not.toHaveBeenCalled();
});

it("records an exhausted existing session before sending another message", async () => {
  const request = { chatId: chat, turnId: turn, budgetId: null, locale: "es" as const, message: "Pintar paredes" };
  rpc.mockImplementation(async (name: string) => {
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId: "session", environmentId: null, hasOriginals: false, turns: [] } };
    if (name === "begin_managed_agent_turn") return { data: { status: "started" } };
    if (["assistant_admission_open", "managed_turn_may_dispatch", "fail_managed_agent_turn"].includes(name)) return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
  provider.mockResolvedValueOnce(Response.json({ agent: { tools: [] }, status: "budget_reached" }));
  await expect(startManagedChat(scope, request, [])).resolves.toBe("started");
  expect(rpc).toHaveBeenCalledWith("fail_managed_agent_turn", expect.objectContaining({ p_failure_code: "session_budget_exceeded" }));
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0][1].method).toBe("GET");
});

it("does not contact the provider on a managed admission limit", async () => {
  rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: { status: "not_found" } }).mockResolvedValueOnce({ data: { status: "limited" } });
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Pintar paredes" }, [])).resolves.toBe("limited");
  expect(provider).not.toHaveBeenCalled();
});

it.each([null, "session"])("requires Spanish replies in new and existing sessions (%s), even with English UI", async (sessionId) => {
  const request = "Quote a bathroom in English.";
  rpc.mockImplementation(async (name: string) => {
    if (name === "begin_managed_agent_turn") return { data: { status: "started" } };
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId, environmentId: null, hasOriginals: false, turns: [] } };
    if (["assistant_admission_open", "managed_turn_may_dispatch", "bind_managed_agent_session", "ack_managed_agent_submission"].includes(name)) return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
  if (!sessionId) provider.mockResolvedValueOnce(Response.json({ id: "session", environment: { id: "environment" } }));
  else provider.mockResolvedValueOnce(Response.json({ agent: { tools: [] } }));
  provider.mockResolvedValueOnce(new Response(null, { status: 202 }));
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "en", message: request }, [])).resolves.toBe("started");
  if (!sessionId) expect(JSON.parse(provider.mock.calls[0][1].body).agent.instructions).toContain("Always write the user-facing reply and generated quote text");
  const contents = JSON.parse(provider.mock.calls.at(-1)![1].body).events[0].input[0].content;
  expect(JSON.parse(contents[0].text)).toMatchObject({ replyLanguage: "es", serverContract: { replyLanguageRule: expect.stringContaining("in Spanish") } });
  expect(contents[1].text).toBe(request);
});

it.each(["new", "existing", "without-web", "existing-without-web", "retired", "disabled"])("keeps the web mode bound to the session during rollout (%s)", async (scenario) => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNT", scope.accountId);
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", ["disabled", "without-web"].includes(scenario) ? "0" : "1");
  vi.stubEnv("MANAGED_PUBLIC_PRICE_SEARCH", "1"); // A stale deployment variable cannot restore the retired tool.
  const sessionId = ["new", "without-web"].includes(scenario) ? null : "session";
  rpc.mockImplementation(async (name: string) => {
    if (name === "begin_managed_agent_turn") return { data: { status: "started" } };
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId, environmentId: null, hasOriginals: false, turns: [] } };
    if (["assistant_admission_open", "managed_turn_may_dispatch", "bind_managed_agent_session", "ack_managed_agent_submission", "request_managed_turn_cleanup", "fail_managed_agent_turn"].includes(name)) return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
  provider.mockResolvedValueOnce(session(scenario === "retired" ? [retiredTool] :
    ["existing", "disabled"].includes(scenario) ? [{ type: "web_search" }] : []));
  provider.mockResolvedValueOnce(new Response(null, { status: 202 }));
  const result = await startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Cotizá materiales" }, []);
  if (scenario === "disabled" || scenario === "retired") {
    expect(result).toBe("expired");
    expect(provider).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("request_managed_turn_cleanup", expect.objectContaining({ p_chat_id: chat }));
    if (scenario === "retired") expect(rpc).toHaveBeenCalledWith("fail_managed_agent_turn", expect.objectContaining({ p_failure_code: "session_expired" }));
    return;
  }
  expect(result).toBe("started");
  if (scenario === "new") {
    const creation = JSON.parse(provider.mock.calls[0][1].body);
    expect(creation.agent.tools.find((tool: { type: string }) => tool.type === "web_search")).toEqual({ type: "web_search", mode: "live" });
    expect(creation.spend_control).toEqual({ limit: 150 });
  }
  const contents = JSON.parse(provider.mock.calls[1][1].body).events[0].input[0].content;
  const pricing = JSON.parse(contents[0].text).serverContract.publicPricing;
  if (scenario === "without-web" || scenario === "existing-without-web") {
    expect(pricing).toBeUndefined();
    if (!sessionId) expect(provider.mock.calls[0][1].body).not.toContain(retiredTool.name);
  } else {
    expect(pricing).toContain("read topic instructions for saved supplier preferences");
    expect(pricing).toContain("look elsewhere for unresolved materials");
    expect(pricing).toContain("Stop searching a material at the first usable reference");
    expect(pricing).toContain("Continue with other materials as needed");
    expect(pricing).toContain("quantity-only or labor-only edits without new research");
  }
});

function enableOriginalsQa() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
  vi.stubEnv("MANAGED_ORIGINALS_QA_ACCOUNT", scope.accountId);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
}
const syntheticFile = { name: "plano-ficticio.pdf", kind: "pdf" as const, type: "inline" as const, path: `/workspace/${turn}-1.pdf`, data: "JVBERg==" };
const fileInput = { chatId: chat, turnId: turn, budgetId: "private-budget", locale: "es" as const, message: "Lee el plano" };
const disabledTools = [{ type: "web_search", mode: "disabled" }, { type: "programmatic_tool_calling", enabled: false }];
const originalSession = (tools: unknown[] = disabledTools, limit: number | null = 25) => Response.json({
  spend_control: { limit },
  agent: { tools, multi_agent: { enabled: false } }, metadata: { originals_policy: "versioned_edit_v1" },
  environment: { type: "openai_hosted", network: { access: "disabled" }, desktop: { enabled: false } },
});

it.each(["local", "pilot"])("sends originals with neither web tools nor budget context (%s)", async (mode) => {
  enableOriginalsQa();
  if (mode === "pilot") {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
    vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", scope.accountId);
    vi.stubEnv("MANAGED_ORIGINALS_PILOT_ACCOUNTS", scope.accountId);
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
    vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNTS", scope.accountId);
  }
  vi.stubEnv("MANAGED_QUOTE_CONTEXT", "1");
  rpc.mockImplementation(async (name: string) => {
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId: null, environmentId: null, hasOriginals: true, turns: [] } };
    if (name === "begin_managed_agent_turn") return { data: { status: "started", document: { title: "SYNTHETIC_PRIVATE_BUDGET" } } };
    if (["assistant_admission_open", "managed_turn_may_dispatch", "bind_managed_agent_session", "ack_managed_agent_submission"].includes(name)) return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
  rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: { status: "not_found" } });
  provider.mockResolvedValueOnce(session()).mockResolvedValueOnce(originalSession()).mockResolvedValueOnce(new Response(null, { status: 202 }));
  await expect(startManagedChat(scope, fileInput, [syntheticFile])).resolves.toBe("started");
  expect(rpc).toHaveBeenCalledWith("begin_managed_agent_turn", expect.objectContaining({ p_budget_id: null,
    p_files: [{ name: syntheticFile.name, kind: syntheticFile.kind }] }));
  const creation = JSON.parse(provider.mock.calls[0][1].body);
  expect(creation.agent.tools).toEqual(disabledTools);
  expect(creation.spend_control).toEqual({ limit: 25 });
  expect(creation.metadata.originals_policy).toBe("versioned_edit_v1");
  expect(creation.environment).toMatchObject({ network: { access: "disabled" }, files: [{ path: syntheticFile.path, type: syntheticFile.type, data: syntheticFile.data }] });
  const context = JSON.parse(JSON.parse(provider.mock.calls[2][1].body).events[0].input[0].content[0].text);
  expect(context.serverContract).toMatchObject({ allowedEdit: null, originalsTurnId: turn });
  expect(context).not.toHaveProperty("openBudget");
});

it("rejects attachments to existing chats before admission", async () => {
  enableOriginalsQa();
  mockTurn();
  rpc.mockResolvedValueOnce({ data: true });
  await expect(startManagedChat(scope, fileInput, [syntheticFile])).resolves.toBe("attachments_new_chat");
  expect(rpc.mock.calls.map(([name]) => name)).not.toContain("begin_managed_agent_turn");
  expect(provider).not.toHaveBeenCalled();
});

const finishFromProvider = (answer: unknown, anchor?: string) => provider
  .mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed" }] }))
  .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
    content: [{ type: "output_text", text: JSON.stringify(answer) }] }, ...(anchor ? [{ type: "message", role: "user",
      content: [{ type: "input_text", text: JSON.stringify({ serverContract: { originalsTurnId: anchor } }) }] }] : [])] }));

describe("durable reconciliation", () => {
  it.each([
    { kind: "open_budget", name: "Ficticio" },
    { kind: "create", operations: [{ op: "add_chapter", id: "pintura", title: "Pintura" }] },
    null,
  ])("returns a read reply but refuses unauthorized changes (%s)", async (edit) => {
    enableOriginalsQa();
    mockTurn({ message: "Lee el plano" }, true, undefined, true);
    finishFromProvider({ message: "El plano muestra 18 m².", edit }, turn).mockResolvedValueOnce(originalSession());
    const rows = await readManagedChat(scope, chat);
    expect(rows?.[0].reply?.message).toContain(edit ? "No guardé cambios" : "El plano muestra 18 m².");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_original_edit");
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_action: null, p_document: null }));
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_budget_navigation");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("read_managed_agent_recovery_budget");
  });

  it("writes a complete new estimate through the scoped original-edit writer after lost acknowledgement", async () => {
    enableOriginalsQa();
    mockTurn({ message: "Crea un presupuesto nuevo a partir de la memoria" }, true, undefined, true);
    finishFromProvider({ message: "Trabajos organizados.", edit: { kind: "create", operations: [
      { op: "set_details", fields: { name: "Reforma" } },
      { op: "add_chapter", id: "paint", title: "Pintura" },
      { op: "add_item", id: "walls", chapterId: "paint", title: "Pintar paredes", description: "", um: "m2", quantity: 18, price: null },
    ] } }, turn).mockResolvedValueOnce(originalSession());
    expect((await readManagedChat(scope, chat))?.[0].reply).toMatchObject({ budgetId: turn, writeStatus: "applied" });
    expect(rpc).toHaveBeenCalledWith("ack_managed_agent_submission", expect.objectContaining({ p_turn_id: turn }));
    expect(rpc).toHaveBeenCalledWith("finish_managed_original_edit", expect.objectContaining({ p_action: "create", p_budget_id: turn,
      p_expected_version: null, p_document: expect.objectContaining({ name: "Reforma", items: [expect.objectContaining({ quantity: 18, price: 0 })] }) }));
  });

  it("updates only the budget and version captured at admission", async () => {
    enableOriginalsQa();
    const document = createBudget({ id: "existing", name: "Cocina" });
    mockTurn({ budget_id: "existing", budget_version: 2, message: "Actualiza el presupuesto «Cocina» con la memoria",
      submitted_at: new Date().toISOString() }, true, { document, item: document.items[0] }, true);
    finishFromProvider({ message: "Completé el alcance.", edit: { kind: "update", operations: [
      { op: "set_details", fields: { intro: "Trabajos de la memoria" } },
    ] } }, turn).mockResolvedValueOnce(originalSession());
    expect((await readManagedChat(scope, chat))?.[0].reply).toMatchObject({ budgetId: "existing", version: 3 });
    expect(rpc).toHaveBeenCalledWith("finish_managed_original_edit", expect.objectContaining({ p_action: "update", p_budget_id: "existing",
      p_expected_version: 2, p_document: expect.objectContaining({ id: "existing", intro: "Trabajos de la memoria" }) }));
  });

  it("ignores a final answer that is not associated with the current original-bearing input", async () => {
    enableOriginalsQa();
    mockTurn({}, true, undefined, true);
    finishFromProvider({ message: "Una respuesta antigua", edit: null }, token);
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "pending", reply: null });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it("retires existing hosted attachment work without fetching provider output", async () => {
    enableOriginalsQa();
    vi.stubEnv("NODE_ENV", "production");
    mockTurn({}, true, undefined, true);
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "cancelled" });
    expect(rpc).toHaveBeenCalledWith("request_managed_turn_cleanup", expect.objectContaining({ p_chat_id: chat }));
    expect(provider).not.toHaveBeenCalled();
  });

  it.each(["look_up_public_material_price", "research_public_material_specs"])("retires a session with the obsolete %s tool", async (name) => {
    mockTurn();
    finishFromProvider({ message: "No entregar", edit: null })
      .mockResolvedValueOnce(session([{ type: "function", name }]));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired", reply: null });
    expect(rpc).toHaveBeenCalledWith("request_managed_turn_cleanup", expect.objectContaining({ p_chat_id: chat }));
    expect(rpc.mock.calls.map(([rpcName]) => rpcName)).not.toContain("finish_managed_agent_turn");
  });

  it("rejects original inspection output when the session reports an unexpected capability", async () => {
    enableOriginalsQa();
    mockTurn({}, true, undefined, true);
    finishFromProvider({ message: "No entregar", edit: null }, turn)
      .mockResolvedValueOnce(originalSession([...disabledTools, { type: "function", name: "unexpected" }]));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired", reply: null });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it("refuses original-assisted output if OpenAI cannot enforce the session limit", async () => {
    enableOriginalsQa();
    mockTurn({}, true, undefined, true);
    finishFromProvider({ message: "No entregar", edit: null }, turn).mockResolvedValueOnce(originalSession(disabledTools, null));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired" });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it.each([true, false])("allows original price lookup only for a typed edit (%s)", async (write) => {
    enableOriginalsQa();
    vi.stubEnv("MANAGED_ORIGINALS_MARKET_PRICES", "1");
    vi.stubEnv("MANAGED_MARKET_REFERENCE_SECRET", "test-only-market-reference-secret");
    mockTurn({ message: write ? "Crea un presupuesto con la memoria" : "Lee la memoria" }, true, undefined, true);
    const value = await originalSession([...disabledTools, marketPriceTool]).json();
    const waiting = () => Response.json({ ...value, required_actions: [{ type: "function_call", turn_id: "current",
      call_id: "price1", name: marketPriceTool.name, arguments: { products: [{ kind: "pintura interior" }] } }] });
    const url = "https://shop.example.test/p/paint-15l";
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "waiting" }] }))
      .mockResolvedValueOnce(waiting()).mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "user",
        content: [{ type: "input_text", text: JSON.stringify({ serverContract: { originalsTurnId: turn } }) }] }] }));
    if (write) provider.mockResolvedValueOnce(Response.json({ status: "completed", output: [
      { type: "web_search_call", status: "completed", action: { type: "open_page", url } },
      { type: "message", content: [{ type: "output_text", text: JSON.stringify({ references: [
        { index: 0, sourceUrl: url, priceEUR: 30, netEUR: 30, unit: "envase de 15 L", packLitres: 15,
          offerText: "Envase de 15 L — 30,00 €", basis: "net", note: "Precio neto publicado" },
      ] }) }] },
    ] }));
    provider.mockResolvedValueOnce(waiting()).mockResolvedValueOnce(new Response(null, { status: 202 }));
    await readManagedChat(scope, chat);
    const outbound = provider.mock.calls.find(([path]) => path.endsWith("/v1/responses"));
    expect(Boolean(outbound)).toBe(write);
    const events = JSON.parse(provider.mock.calls.at(-1)?.[1].body).events;
    expect(events[0]).toMatchObject({ type: "agent.session.input.tool_result", success: true });
    const evidence = JSON.parse(events[0].output).references;
    if (!write) { expect(evidence).toEqual([]); return; }
    expect(evidence).toMatchObject([{ sourceUrl: url, netEUR: 30, marketPackLitres: 15 }]);
    finishFromProvider({ message: "Preparado.", edit: { kind: "create", operations: [
      { op: "add_chapter", id: "paint", title: "Pintura" },
      { op: "add_item", id: "walls", chapterId: "paint", title: "Pintar paredes", description: "", um: "m2", quantity: 12, price: null },
      { op: "set_item_breakdown", id: "walls", priceStatus: "calculated", breakdown: {
        materials: [{ id: "paint", description: "Pintura", quantity: 100, price: 30, sourceLabel: evidence[0].sourceLabel,
          sourceUrl: evidence[0].sourceUrl, marketReceipt: evidence[0].marketReceipt, marketPackLitres: 15, marketLitres: 4 }], labor: { hours: 0, ratePerHour: 0 },
        otherCost: 0, notes: "Solo suministro" } },
    ] } }, turn).mockResolvedValueOnce(Response.json(value));
    expect((await readManagedChat(scope, chat))?.[0].reply?.writeStatus).toBe("applied");
    const saved = rpc.mock.calls.find(([name]) => name === "finish_managed_original_edit")?.[1].p_document;
    expect(saved.items[0].price).toBe(8);
    const material = saved.items[0].breakdown.materials[0];
    expect(material).toMatchObject({ price: 30, quantity: 4 / 15, sourceUrl: url });
    expect(material.sourceLabel).toContain("4 L ÷ 15 L = 8 EUR netos; no es un precio de venta");
    for (const key of ["marketReceipt", "marketPackLitres", "marketLitres"]) expect(material).not.toHaveProperty(key);
  });

  it("does not execute provider-requested tools from an originals chat", async () => {
    enableOriginalsQa();
    mockTurn({}, true, undefined, true);
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "waiting" }] }));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired" });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("read_managed_company_preference");
  });

  it("retires a native session revoked during an in-flight turn without writing", async () => {
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
    mockTurn();
    finishFromProvider({ message: "No entregar", edit: { kind: "open_budget", name: "Ficticio" } })
      .mockResolvedValueOnce(session([{ type: "web_search" }]));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired", reply: null });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_budget_navigation");
  });

  it("marks an invalidated job cancelled and queues its remote session without reading provider output", async () => {
    mockTurn({}, false);
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "cancelled" });
    expect(rpc).toHaveBeenCalledWith("request_managed_turn_cleanup", expect.objectContaining({ p_chat_id: chat, p_turn_id: turn }));
    expect(provider).not.toHaveBeenCalled();
  });
  it("fails a job removed from the invitation list without reading chat or calling the provider", async () => {
    mockTurn();
    vi.stubEnv("BUDGET_ASSISTANT_ACCOUNTS", "");
    await expect(recoverManagedChats()).resolves.toEqual({ claimed: 1, deferred: 0 });
    expect(rpc).toHaveBeenCalledWith("fail_managed_agent_turn", expect.objectContaining({ p_failure_code: "cancelled", p_turn_id: turn }));
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("read_managed_agent_chat");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
    expect(provider).not.toHaveBeenCalled();
  });
  it("persists a clear model failure without reading drafts or writing a quote", async () => {
    mockTurn();
    provider.mockResolvedValue(Response.json({ data: [{ id: "current", status: "failed", error: { message: "do not persist provider text" } }] }));
    await expect(recoverManagedChats()).resolves.toEqual({ claimed: 1, deferred: 0 });
    expect(await readManagedChat(scope, chat)).toEqual([{ id: turn, state: "failed", failure: "model_failed",
      message: "Prepara un presupuesto", reply: null, files: [], canRevise: false, revising: false }]);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
    expect(provider.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
  });

  it.each(["session_budget_exceeded", "project_spend_limit_exceeded"])("records %s without resending or altering saved work", async (code) => {
    mockTurn();
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "failed" }] }))
        .mockResolvedValueOnce(Response.json({ id: "current", status: "failed", error: { code, message: "private diagnostic" },
          started_at: 20, completed_at: 23, usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0 }, output_tokens: 4 } }))
        .mockResolvedValueOnce(Response.json({ spend_control: { limit: 150, consumed: 0 }, metadata: { chat: "private diagnostic" } }))
        .mockResolvedValueOnce(Response.json({ has_more: false, data: [{ type: "web_search_call", action: { url: "private diagnostic" } }] }));
      const failure = code === "session_budget_exceeded" ? code : "model_failed";
      expect(await readManagedChat(scope, chat)).toEqual([expect.objectContaining({ state: "failed", failure, reply: null })]);
      await readManagedChat(scope, chat);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ providerError: code, failure, saved: false, providerMs: 3000,
        cachedInputTokens: 0, uncachedInputTokens: 100, reasoningTokens: null, sessionLimitUsdCents: 150,
        sessionConsumedUsdCents: 0, webSearchCalls: 1, functionCalls: 0 });
      expect(log.mock.calls[0][0]).not.toContain("private diagnostic");
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
      expect(provider.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
    } finally { log.mockRestore(); }
  });

  it("leaves the turn pending on a transient provider failure and releases only its own lease", async () => {
    mockTurn();
    provider.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(recoverManagedChats()).resolves.toEqual({ claimed: 1, deferred: 1 });
    expect(rpc).toHaveBeenCalledWith("release_managed_agent_recovery", expect.objectContaining({ p_token: token, p_delay_seconds: 30 }));
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("fail_managed_agent_turn");
  });

  it("does not reuse the previous provider result and gives a new final item time to appear", async () => {
    mockTurn();
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "prior", status: "completed", completed_at: 1 }] }));
    expect((await readManagedChat(scope, chat))?.[0].state).toBe("pending");
    expect(provider).toHaveBeenCalledTimes(1);
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed", completed_at: Date.now() / 1000 }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "commentary", status: "completed" }] }));
    expect((await readManagedChat(scope, chat))?.[0].state).toBe("pending");
  });

  it("marks an invalid final result incomplete, never saving a partial quote", async () => {
    mockTurn();
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: '{"edit":' }] }] })).mockResolvedValueOnce(session());
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "incomplete", reply: null });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it("replaces a code artifact and withholds an otherwise well-formed navigation or edit", async () => {
    mockTurn();
    const answer = { message: "Here is the program: print('SCOPE-CHECK-OK')", edit: { kind: "open_budget", name: "Demo" } };
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(answer) }] }] }));
    provider.mockResolvedValueOnce(session());
    const result = await readManagedChat(scope, chat);
    expect(result?.[0].reply?.message).toContain("no a escribir ni ejecutar programas");
    expect(JSON.stringify(result)).not.toContain("SCOPE-CHECK-OK");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_budget_navigation");
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_action: null, p_document: null }));
  });

  it.each([
    ["Resume el presupuesto abierto", { kind: "update", operations: [{ op: "set_details", fields: { name: "Otra obra" } }] }],
    ["Cuánto IVA lleva este presupuesto", { kind: "create", operations: [{ op: "add_chapter", id: "sample", title: "Muestra" }] }],
    ["Actualiza mi contraseña", { kind: "update", operations: [{ op: "set_details", fields: { intro: "Cambio no autorizado" } }] }],
    ["Lee la partida y dime cuánto costaba", { kind: "restore_item", itemId: "walls", version: 1 }],
    ["Resume el presupuesto Cocina", { kind: "open_budget", name: "Cocina" }],
    ["Actualiza este presupuesto", { kind: "create", operations: [{ op: "add_chapter", id: "sample", title: "Muestra" }] }],
  ])("rejects a text-mode provider operation not authorized by %s", async (message, edit) => {
    mockTurn({ message, budget_id: "budget-a", budget_version: 3 });
    finishFromProvider({ message: "Cambios hechos", edit }).mockResolvedValueOnce(session());
    expect((await readManagedChat(scope, chat))?.[0].reply?.message).toContain("No guardé cambios");
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_action: null, p_document: null }));
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_budget_navigation");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("read_managed_agent_recovery_budget");
  });

  it("retires a text session with an unexpected enabled capability", async () => {
    mockTurn();
    finishFromProvider({ message: "Resultado", edit: null }).mockResolvedValueOnce(session([{ type: "function", name: "unexpected" }]));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired" });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it("restores historical item content on the bound budget without moving it or changing other items", async () => {
    const walls = { id: "walls", title: "Paredes", chapterId: "painting", order: 0, code: "1.1", description: "", um: "m2" as const, quantity: 20, price: 12.5 };
    const ceiling = { ...walls, id: "ceiling", title: "Techo", order: 1, code: "1.2" };
    const document = createBudget({ id: "budget-a", chapters: [{ id: "painting", title: "Pintura", order: 0 }], items: [walls, ceiling] });
    mockTurn({ message: "Deja Pintar paredes como estaba antes", budget_id: document.id, budget_version: 3 }, true, {
      document, item: { ...walls, chapterId: "old", order: 4, code: "3.5", quantity: 12 },
    });
    const answer = { message: "Restaurar paredes", edit: { kind: "restore_item", itemId: walls.id, version: 1 } };
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(answer) }] }] })).mockResolvedValueOnce(session());
    await readManagedChat(scope, chat);
    expect(rpc).toHaveBeenCalledWith("read_assistant_item_revision", { p_account_id: scope.accountId, p_actor_id: scope.userId,
      p_budget_id: document.id, p_expected_version: 3, p_item_id: walls.id, p_source_version: 1 });
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_action: "update",
      p_document: expect.objectContaining({ items: [{ ...walls, quantity: 12 }, ceiling] }) }));
  });

  it.each(["calculated", "pending"])("saves a native net price with a %s breakdown without fetching the supplier or requiring a receipt", async (priceStatus) => {
    mockTurn();
    vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
    vi.stubEnv("MANAGED_PUBLIC_PRICE_SEARCH", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
    const sourceUrl = "https://shop.example.test/p/toallero";
    const notes = `109,06 € IVA incluido / 1,21 = 90,13 € sin IVA por unidad. ${priceStatus === "pending" ? "Instalación pendiente." : "Solo suministro."}`;
    const answer = { message: "Referencia de precio con IVA convertida a neto.", edit: { kind: "create", operations: [
      { op: "add_chapter", id: "bath", title: "Baño" },
      { op: "add_item", id: "rail", chapterId: "bath", title: "Toallero", description: "Suministro", um: "ud", quantity: 1, price: null },
      { op: "set_item_breakdown", id: "rail", priceStatus, breakdown: { notes, materials: [{ id: "cost", description: "Toallero", quantity: 1,
        price: 90.13, sourceLabel: "Precio publicado 109,06 € IVA incluido", sourceUrl }], labor: { hours: 0, ratePerHour: 0 }, otherCost: 0 } },
    ] } };
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "completed" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(answer) }] }] }));
    provider.mockResolvedValueOnce(session([{ type: "web_search" }]));
    await readManagedChat(scope, chat);
    expect(provider).toHaveBeenCalledTimes(3);
    expect(provider.mock.calls.every(([url]) => url.startsWith("https://api.openai.com/"))).toBe(true);
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_action: "create", p_document: expect.objectContaining({
      ivaPending: true, items: [expect.objectContaining({ price: priceStatus === "pending" ? 0 : 90.13, breakdown: expect.objectContaining({ notes,
        materials: [expect.objectContaining({ sourceUrl, price: 90.13 })],
      }) })],
    }) }));
  });

  it("answers the full quote context round in stable order", async () => {
    mockTurn();
    vi.stubEnv("MANAGED_QUOTE_CONTEXT", "1");
    const actions = [
      { type: "function_call", turn_id: "current", call_id: "instructions_call", name: "read_quote_context", arguments: { topic: "instructions" } },
      { type: "function_call", turn_id: "current", call_id: "labor_call", name: "read_quote_context", arguments: { topic: "labor" } },
    ];
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "waiting" }] }))
      .mockResolvedValueOnce(Response.json({ agent: { tools: [] }, required_actions: actions }))
      .mockResolvedValueOnce(Response.json({ agent: { tools: [] }, required_actions: [...actions].reverse() }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    await readManagedChat(scope, chat);
    expect(JSON.parse(provider.mock.calls[3][1].body).events).toEqual([
      { type: "agent.session.input.tool_result", turn_id: "current", call_id: "instructions_call", success: true, output: '{"entry":null}' },
      { type: "agent.session.input.tool_result", turn_id: "current", call_id: "labor_call", success: true, output: '{"entry":null}' },
    ]);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
  });

  it.each(["waiting", "completed", "revision"])("retires the fixed-catalog session before any result, write or revision (%s)", async (phase) => {
    vi.stubEnv("MANAGED_QUOTE_CONTEXT", "1");
    mockTurn(phase === "revision" ? { revision_token: token, submitted_at: null } : {});
    if (phase === "revision") provider.mockResolvedValueOnce(session([retiredTool]));
    else provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: phase }] }));
    if (phase === "waiting") provider.mockResolvedValueOnce(Response.json({ agent: { tools: [] }, required_actions: [
      { type: "function_call", turn_id: "current", call_id: "context_call", name: "read_quote_context", arguments: { topic: "instructions" } },
      { type: "function_call", turn_id: "current", call_id: "price_call", name: retiredTool.name, arguments: {} },
    ] }));
    if (phase === "completed") provider.mockResolvedValueOnce(Response.json({ data: [{ type: "message", role: "assistant", phase: "final_answer", status: "completed",
      content: [{ type: "output_text", text: JSON.stringify({ message: "Resultado", edit: { kind: "create", operations: [{ op: "add_chapter", id: "bath", title: "Baño" }] } }) }] }] }))
      .mockResolvedValueOnce(session([retiredTool]));
    expect((await readManagedChat(scope, chat))?.[0]).toMatchObject({ state: "failed", failure: "session_expired", reply: null });
    const rpcNames = rpc.mock.calls.map(([name]) => name);
    expect(rpcNames.indexOf("request_managed_turn_cleanup")).toBeGreaterThanOrEqual(0);
    expect(rpcNames.indexOf("fail_managed_agent_turn")).toBeGreaterThan(rpcNames.indexOf("request_managed_turn_cleanup"));
    expect(rpcNames).not.toContain("finish_managed_agent_turn");
    expect(rpcNames).not.toContain("read_managed_company_preference");
    expect(provider.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
  });

  it("discards final text from before the steering input and saves only a matching revision", async () => {
    const revisionToken = "f0000000-0000-4000-8000-000000000092";
    mockTurn({ revision_token: revisionToken, revision_of: token, submitted_at: new Date().toISOString() });
    const model = () => Response.json({ data: [{ id: "current", status: "completed", completed_at: Date.now() / 1000 }] });
    const anchor = { type: "message", role: "user", content: [{ type: "input_text", text: JSON.stringify({ serverContract: { revisionToken } }) }] };
    const final = { type: "message", role: "assistant", phase: "final_answer", status: "completed",
      content: [{ type: "output_text", text: JSON.stringify({ message: "Updated answer", edit: null, revisionToken }) }] };
    provider.mockResolvedValueOnce(model()).mockResolvedValueOnce(Response.json({ data: [anchor, final] }));
    expect((await readManagedChat(scope, chat))?.[0].state).toBe("pending");
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("finish_managed_agent_turn");
    provider.mockResolvedValueOnce(model()).mockResolvedValueOnce(Response.json({ data: [final, anchor] })).mockResolvedValueOnce(session());
    const result = await readManagedChat(scope, chat);
    expect(result?.[0]).toMatchObject({ state: "completed", reply: { message: "Updated answer" } });
    expect(JSON.stringify(result)).not.toContain(revisionToken);
    expect(rpc).toHaveBeenCalledWith("finish_managed_agent_turn", expect.objectContaining({ p_revision_token: revisionToken, p_message: "Updated answer" }));
  });
});
