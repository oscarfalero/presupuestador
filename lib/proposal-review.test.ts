import { expect, it } from "vitest";
import { reviewFields } from "./proposal-review";

it("expands only changed item fields and keeps stable identifiers in the comparison", () => {
  const item = { id: "paint", chapterId: "work", order: 0, code: "1.1", title: "Paint", description: "Walls", um: "m2" as const, price: 10, quantity: 3 };
  expect(reviewFields([{ entity: "item", id: item.id, before: item, after: { ...item, price: 12 } }])).toEqual([
    { entity: "item", id: "paint", label: "1.1 Paint", field: "price", before: 10, after: 12 },
  ]);
});
