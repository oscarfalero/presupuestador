import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readManagedChat, startManagedChat } from "./managed-chat";
import { recoverManagedChats } from "./managed-chat-recovery";
import { createBudget, type Budget } from "./budget-types";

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

function mockTurn(extra: Record<string, unknown> = {}, mayDispatch = true, restore?: { document: Budget; item: Budget["items"][number] }) {
  let row = { ...pending(), ...extra };
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "managed_turn_may_dispatch") return { data: mayDispatch };
    if (restore && name === "read_managed_agent_recovery_budget") return { data: { status: "ok", document: restore.document } };
    if (restore && name === "read_assistant_item_revision") return { data: { status: "found", version: 1, item: restore.item } };
    if (name === "request_managed_turn_cleanup") return { data: true };
    if (name === "claim_managed_agent_revision_dispatch") return { data: token };
    if (name === "read_managed_company_preference") return { data: { status: "ok", text: null } };
    if (name === "claim_managed_agent_recovery") return { data: [{ ...scope, chatId: chat, turnId: turn, token }] };
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId: "session", environmentId: "environment", turns: [row] } };
    if (name === "fail_managed_agent_turn") {
      row = { ...row, state: "failed", failure_code: String(args.p_failure_code) };
      return { data: true };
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

it("does not contact the provider on a managed admission limit", async () => {
  rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: { status: "limited" } });
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Pintar paredes" }, [])).resolves.toBe("limited");
  expect(provider).not.toHaveBeenCalled();
});

it.each([null, "session"])("requires Spanish replies in new and existing sessions (%s), even with English UI", async (sessionId) => {
  const request = "Quote a bathroom in English.";
  rpc.mockImplementation(async (name: string) => {
    if (name === "begin_managed_agent_turn") return { data: { status: "started", sessionId, environmentId: sessionId ? "environment" : null } };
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
    if (name === "begin_managed_agent_turn") return { data: { status: "started", sessionId, environmentId: sessionId ? "environment" : null } };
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

function enableIsolatedQa() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "1");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "0");
  vi.stubEnv("MANAGED_ISOLATED_WEB_QA_ACCOUNT", scope.accountId);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:56321");
}
const isolatedTool = { type: "function", name: "research_public_material_specs" };
function enableHostedOriginalsBeta() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MANAGED_CHAT_ORIGINALS", "0");
  vi.stubEnv("MANAGED_NATIVE_WEB_SEARCH", "1");
  vi.stubEnv("MANAGED_NATIVE_WEB_ACCOUNT", scope.accountId);
  vi.stubEnv("MANAGED_ORIGINALS_BETA_ACCOUNT", scope.accountId);
}

it.each(["local-original", "hosted-original", "hosted-text"])("keeps originals and native search separated (%s)", async (scenario) => {
  if (scenario === "local-original") enableIsolatedQa();
  else enableHostedOriginalsBeta();
  rpc.mockImplementation(async (name: string) => {
    if (name === "read_managed_agent_chat") return { data: { status: "not_found" } };
    if (name === "begin_managed_agent_turn") return { data: { status: "started", sessionId: null, environmentId: null } };
    if (["assistant_admission_open", "managed_turn_may_dispatch", "bind_managed_agent_session", "ack_managed_agent_submission"].includes(name)) return { data: true };
    throw new Error(`Unexpected RPC ${name}`);
  });
  provider.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(null, { status: 202 }));
  const file = { name: "plano-ficticio.pdf", kind: "pdf" as const, type: "inline" as const, path: `/workspace/${turn}-1.pdf`, data: "JVBERg==" };
  const files = scenario === "hosted-text" ? [] : [file];
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Cotizá según el plano" }, files)).resolves.toBe("started");
  const creation = JSON.parse(provider.mock.calls[0][1].body);
  if (scenario === "hosted-text") {
    expect(creation.agent.tools).toContainEqual({ type: "web_search", mode: "live" });
    expect(creation.agent.tools).not.toContainEqual(expect.objectContaining(isolatedTool));
    expect(creation.environment).not.toHaveProperty("files");
    return;
  }
  expect(creation.agent).toMatchObject({ model: "gpt-6.1-terra", reasoning: { effort: "low" },
    instructions: expect.stringContaining("return the valid provisional edit even if costs, measurements or tax remain pending") });
  expect(creation.agent.tools).toContainEqual(expect.objectContaining(isolatedTool));
  expect(creation.agent.tools).not.toContainEqual(expect.objectContaining({ type: "web_search" }));
  expect(creation.environment).toMatchObject({ network: { access: "disabled" }, files: [{ path: file.path, type: file.type, data: file.data }] });
  const contract = JSON.parse(JSON.parse(provider.mock.calls[1][1].body).events[0].input[0].content[0].text).serverContract;
  expect(contract.originalsEvidence).toContain("whether to use that reference or check current prices online");
  expect(contract.publicPricing).toContain("research_public_material_specs");
});

it("rejects hosted uploads to existing chats before admission without retiring those chats", async () => {
  enableHostedOriginalsBeta();
  rpc.mockImplementation(async (name: string) => {
    if (name === "assistant_admission_open") return { data: true };
    if (name === "read_managed_agent_chat") return { data: { status: "ok", sessionId: "session", environmentId: "environment", turns: [] } };
    throw new Error(`Unexpected RPC ${name}`);
  });
  await expect(startManagedChat(scope, { chatId: chat, turnId: turn, budgetId: null, locale: "es", message: "Añade el plano" },
    [{ name: "prueba.pdf", kind: "pdf", type: "inline", path: "/workspace/prueba.pdf", data: "JVBERg==" }])).resolves.toBe("attachments_new_chat");
  expect(provider).not.toHaveBeenCalled();
});

describe("durable reconciliation", () => {
  it("defers hosted paid research in foreground polling and lets the leased worker continue", async () => {
    enableHostedOriginalsBeta();
    mockTurn();
    const turns = () => Response.json({ data: [{ id: "current", status: "waiting" }] });
    const round = () => Response.json({ agent: { tools: [isolatedTool] }, required_actions: [
      { type: "function_call", turn_id: "current", call_id: "hosted-isolated", name: isolatedTool.name, arguments: { products: ["pavimento C3"], preferredDomains: [] } },
    ] });
    provider.mockResolvedValueOnce(turns()).mockResolvedValueOnce(round());
    expect((await readManagedChat(scope, chat))?.[0].state).toBe("pending");
    expect(provider).toHaveBeenCalledTimes(2);
    provider.mockResolvedValueOnce(turns()).mockResolvedValueOnce(round()).mockResolvedValueOnce(Response.json({ status: "completed", output: [
      { type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: '{"references":[]}' }] },
    ] })).mockResolvedValueOnce(round()).mockResolvedValueOnce(new Response(null, { status: 202 }));
    expect(await recoverManagedChats()).toEqual({ claimed: 1, deferred: 0 });
    expect(provider.mock.calls[4][0]).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(provider.mock.calls[6][1].body).events[0]).toMatchObject({ success: true });
  });
  it.each([true, false])("fences an isolated callback when its rollout is removed (enabled=%s)", async (enabled) => {
    enableIsolatedQa();
    if (!enabled) vi.stubEnv("MANAGED_ISOLATED_WEB_QA_ACCOUNT", "");
    vi.stubEnv("MANAGED_QUOTE_CONTEXT", "0");
    mockTurn({ message: "PRIVATE_CHAT_CANARY", files: [{ name: "PRIVATE_FILE_CANARY.pdf", kind: "pdf" }] });
    const args = { products: ["pavimento C3"], preferredDomains: [] };
    const round = () => Response.json({ agent: { tools: [isolatedTool] }, required_actions: [
      { type: "function_call", turn_id: "current", call_id: "isolated-integration", name: isolatedTool.name, arguments: args },
    ] });
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "current", status: "waiting" }] })).mockResolvedValueOnce(round());
    if (enabled) provider.mockResolvedValueOnce(Response.json({ status: "completed", output: [
      { type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: '{"references":[]}' }] },
    ] })).mockResolvedValueOnce(round()).mockResolvedValueOnce(new Response(null, { status: 202 }));
    const rows = await readManagedChat(scope, chat);
    if (!enabled) {
      expect(rows?.[0]).toMatchObject({ state: "failed", failure: "session_expired" });
      expect(provider).toHaveBeenCalledTimes(2);
      return;
    }
    expect(rows?.[0].state).toBe("pending");
    const [url, options] = provider.mock.calls[2];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(options.body).input).toBe(JSON.stringify(args));
    expect(options.body).not.toContain("PRIVATE_");
    expect(JSON.parse(provider.mock.calls[4][1].body).events[0]).toMatchObject({ success: true, output: '{"references":[]}' });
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
    expect(provider).toHaveBeenCalledTimes(1);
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

  it("restores historical item content on the bound budget without moving it or changing other items", async () => {
    const walls = { id: "walls", title: "Paredes", chapterId: "painting", order: 0, code: "1.1", description: "", um: "m2" as const, quantity: 20, price: 12.5 };
    const ceiling = { ...walls, id: "ceiling", title: "Techo", order: 1, code: "1.2" };
    const document = createBudget({ id: "budget-a", chapters: [{ id: "painting", title: "Pintura", order: 0 }], items: [walls, ceiling] });
    mockTurn({ budget_id: document.id, budget_version: 3 }, true, {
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
      .mockResolvedValueOnce(Response.json({ required_actions: actions }))
      .mockResolvedValueOnce(Response.json({ required_actions: [...actions].reverse() }))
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
    if (phase === "waiting") provider.mockResolvedValueOnce(Response.json({ required_actions: [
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
