import { expect, it } from "vitest";
import { managedBudgetHref, managedNavigationTarget } from "./managed-navigation";

it("uses only an encoded budget editor route", () => {
  expect(managedBudgetHref("legacy id #2")).toBe("/budgets/legacy%20id%20%232");
  for (const id of ["..", "//elsewhere.test", "https://elsewhere.test", "a\\b", "some\nwhere"]) expect(managedBudgetHref(id)).toBeNull();
  expect(managedBudgetHref("%2F")).toBe("/budgets/%252F");
});

it("opens an authorized read or a confirmed write, not a conflict or incomplete reply", () => {
  expect(managedNavigationTarget({ openBudgetId: "authorized" })).toBe("/budgets/authorized");
  expect(managedNavigationTarget({ budgetId: "saved", writeStatus: "applied", version: 1 })).toBe("/budgets/saved");
  expect(managedNavigationTarget({ budgetId: "saved", writeStatus: "applied" })).toBeNull();
  expect(managedNavigationTarget({ openBudgetId: "conflicting", writeStatus: "conflict" })).toBeNull();
});
