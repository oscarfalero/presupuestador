import { z } from "zod";

const itemsSchema = z.object({ data: z.array(z.object({ type: z.string(), role: z.string().nullish(),
  phase: z.string().nullish(), status: z.string().nullish(), content: z.unknown().optional() })) });
const textParts = z.array(z.object({ type: z.string(), text: z.string().optional() }));

// The provider returns newest items first; only completed public final answers qualify.
export function managedAgentFinalText(payload: unknown) {
  const items = itemsSchema.parse(payload);
  return items.data.filter((item) => item.type === "message" && item.role === "assistant" &&
    item.phase === "final_answer" && item.status === "completed").reverse().flatMap((item) =>
    (textParts.safeParse(item.content).data ?? []).filter((part) => part.type === "output_text").map((part) => part.text ?? ""),
  ).join("\n").trim();
}
