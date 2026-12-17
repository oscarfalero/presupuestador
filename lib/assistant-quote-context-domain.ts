import { z } from "zod";

export const quoteContextTopic = z.enum(["vat", "margin", "presentation"]);
const agentTopic = z.enum([...quoteContextTopic.options, "labor", "instructions"]);
const percent = z.number().min(0).max(100).multipleOf(0.01);
const fields = [
  z.strictObject({ topic: z.literal("vat"), value: z.strictObject({ ratePercent: percent }) }),
  z.strictObject({ topic: z.literal("margin"), value: z.strictObject({ markupOnCostPercent: percent }) }),
  z.strictObject({ topic: z.literal("presentation"), value: z.strictObject({ detail: z.enum(["concise", "detailed"]) }) }),
] as const;
export const quoteContextValue = z.discriminatedUnion("topic", fields);
const version = z.int().nonnegative().max(2_147_483_646);
const setFields = { action: z.literal("set"), expectedVersion: version, validThrough: z.iso.date().nullable().optional() };
export const quoteContextMutation = z.union([
  z.discriminatedUnion("topic", [fields[0].extend(setFields), fields[1].extend(setFields), fields[2].extend(setFields)]),
  z.strictObject({ action: z.literal("archive"), topic: quoteContextTopic, expectedVersion: version.min(1) }),
]);
export const quoteContextQuery = z.strictObject({ topic: agentTopic });