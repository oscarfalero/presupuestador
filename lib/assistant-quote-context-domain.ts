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
export const quoteContextQuery = z.strictObject({ topic: agentTopic });