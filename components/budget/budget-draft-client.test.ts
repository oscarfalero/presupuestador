import { afterEach, describe, expect, it, vi } from "vitest";
import { createBudget } from "../../lib/budget-types";
import { createDraftBudgetStore, useBudgetStore } from "../../lib/store";
import { useSyncStore } from "../../lib/sync-status";
import { fetchDraftBudget, postDraftCreate, serializeDraftCreate, syncReviewedBudget, watchDraftScope } from "./budget-draft-client";
import { managedDraftHref } from "./budget-draft-path";

const scope = { userId: "5b54d50e-1047-4e75-8625-76fda623fcf2", accountId: "9dbe05ca-e0cd-4161-b177-8186d026a74e" };
const chat = "b046448f-4dcf-48e8-9892-99dfbeebceee";
const turn = "7fccf90f-4d05-45ae-9522-05ee48e9b3e8";
const draft = createBudget({ id: turn, name: "Kitchen" });

const before = useSyncStore.getState();
afterEach(() => {
  vi.unstubAllGlobals();
  useSyncStore.setState(before);
});

function mockFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const signal = () => new AbortController().signal;

describe("managed original draft review", () => {
  it("only produces a review route for two UUIDs", () => {
    expect(managedDraftHref(chat, turn)).toBe(`/budgets/draft/${chat}/${turn}`);
    expect(managedDraftHref("../budgets", turn)).toBeNull();
    expect(managedDraftHref(chat, `${turn}\n`)).toBeNull();
    expect(managedDraftHref(chat, encodeURIComponent("/test"))).toBeNull();
  });

  it("loads only the requested turn document using the review scope", async () => {
    const fetch = mockFetch().mockResolvedValueOnce(Response.json({ draft }));
    await expect(fetchDraftBudget(chat, turn, scope, signal())).resolves.toMatchObject({ status: "loaded", draft: { id: turn, name: draft.name } });
    expect(fetch).toHaveBeenCalledWith(`/api/managed-chat?chat=${chat}&draft=${turn}`, expect.objectContaining({
      cache: "no-store", headers: { "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId },
    }));
    fetch.mockResolvedValueOnce(Response.json({ draft: { ...draft, id: chat } }));
    await expect(fetchDraftBudget(chat, turn, scope, signal())).rejects.toThrow();
  });

  it("separates forbidden, missing and retryable draft loads", async () => {
    const fetch = mockFetch();
    for (const [status, result] of [[403, "forbidden"], [404, "missing"]] as const) {
      fetch.mockResolvedValueOnce(new Response(null, { status }));
      await expect(fetchDraftBudget(chat, turn, scope, signal())).resolves.toEqual({ status: result });
    }
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(fetchDraftBudget(chat, turn, scope, signal())).rejects.toThrow();
  });

  it("keeps metadata, chapters, items, and undo private to each review until explicit save", () => {
    const fetch = mockFetch();
    const globalState = useBudgetStore.getState();
    const first = createDraftBudgetStore(draft);
    const second = createDraftBudgetStore(draft);
    first.getState().setMeta({ name: "Edited" });
    const chapter = first.getState().addChapter("Labor");
    const item = first.getState().addItem(chapter, "Install");
    first.getState().removeItem(item);
    expect(first.getState().undoDelete()).toBe(true);
    const document = first.getState().budgets[turn];
    expect(document.items).toMatchObject([{ id: item, title: "Install" }]);
    expect(second.getState().budgets[turn]).toEqual(draft);
    expect(useBudgetStore.getState()).toBe(globalState);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(serializeDraftCreate(turn, document))).toEqual({ action: "create", operationId: turn, budgetId: turn, document });
  });

  it("can replay the exact web create and distinguishes a conflicting receipt", async () => {
    const fetch = mockFetch()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: "applied", version: 1, replayed: true }))
      .mockResolvedValueOnce(Response.json({ status: "idempotency_conflict" }, { status: 409 }));
    const body = serializeDraftCreate(turn, draft);
    await expect(postDraftCreate(body, scope, signal())).rejects.toThrow();
    await expect(postDraftCreate(body, scope, signal())).resolves.toEqual({ status: "applied", version: 1 });
    await expect(postDraftCreate(body, scope, signal())).resolves.toEqual({ status: "conflict" });
    for (const [url, options] of fetch.mock.calls) {
      expect(url).toBe("/api/budget-sync");
      expect(options).toMatchObject({ method: "POST", body, headers: {
        "Content-Type": "application/json", "X-Budget-User": scope.userId, "X-Budget-Account": scope.accountId,
      } });
    }
  });

  it("aborts an in-flight review immediately when the scope is removed", () => {
    useSyncStore.setState({ budgetReady: true, budgetScope: scope });
    const controller = new AbortController();
    const stop = watchDraftScope(scope, controller);
    useSyncStore.getState().setBudgetScope(null);
    expect(controller.signal.aborted).toBe(true);
    stop();
  });

  it("uses an authorized live read before reporting, not a stale or deleted receipt", async () => {
    const page = { mode: "versioned", ...scope, rows: [] };
    const fetch = mockFetch().mockResolvedValueOnce(Response.json({ ...page, accountId: chat }))
      .mockResolvedValueOnce(Response.json(page));
    useSyncStore.setState({ budgetReady: true, budgetScope: scope });
    await expect(syncReviewedBudget(turn, scope, signal(), 1)).rejects.toThrow("Budget scope changed");
    await expect(syncReviewedBudget(turn, scope, signal(), 1)).resolves.toBe(false);
    expect(useSyncStore.getState().savedHint).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reports the verified version and waits for sync rather than opening stale local content", async () => {
    const saved = { ...draft, name: "Saved", updatedAt: "2026-01-03T00:00:00.000Z" };
    const page = { mode: "versioned", ...scope, rows: [{ id: turn, version: 3, document: saved }] };
    mockFetch().mockResolvedValueOnce(Response.json(page));
    useSyncStore.setState({ budgetReady: true, budgetScope: scope });
    const global = useBudgetStore.getState();
    const controller = new AbortController();
    try {
      useBudgetStore.setState({ budgets: { ...global.budgets, [turn]: draft } });
      const completed = vi.fn();
      const synced = syncReviewedBudget(turn, scope, controller.signal, 1);
      void synced.then(completed, () => undefined);
      await vi.waitFor(() => expect(useSyncStore.getState().savedHint).toEqual({ ...scope, id: turn, version: 3 }));
      expect(completed).not.toHaveBeenCalled();
      expect(useBudgetStore.getState().budgets[turn]).toBe(draft);
      useBudgetStore.setState({ budgets: { ...global.budgets, [turn]: saved } });
      await expect(synced).resolves.toBe(true);
    } finally {
      controller.abort();
      useBudgetStore.setState(global);
    }
  });
});
