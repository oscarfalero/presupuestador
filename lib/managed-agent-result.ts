import { z } from "zod";

const itemsSchema = z.object({ data: z.array(z.object({ type: z.string(), role: z.string().nullish(),
  phase: z.string().nullish(), status: z.string().nullish(), content: z.unknown().optional() })) });
const textParts = z.array(z.object({ type: z.string(), text: z.string().optional() }));

function finalText(items: z.infer<typeof itemsSchema>["data"]) {
  return items.filter((item) => item.type === "message" && item.role === "assistant" &&
    item.phase === "final_answer" && item.status === "completed").reverse().flatMap((item) =>
    (textParts.safeParse(item.content).data ?? []).filter((part) => part.type === "output_text").map((part) => part.text ?? ""),
  ).join("\n").trim();
}

// The provider returns newest items first; only completed public final answers qualify.
export function managedAgentFinalText(payload: unknown) {
  return finalText(itemsSchema.parse(payload).data);
}

export function managedAgentRevisionEvidence(payload: unknown, revisionToken: string) {
  return inputEvidence(payload, "revisionToken", revisionToken);
}

export function managedAgentOriginalsEvidence(payload: unknown, turnId: string) {
  return inputEvidence(payload, "originalsTurnId", turnId);
}

function inputEvidence(payload: unknown, key: string, value: string) {
  const { data } = itemsSchema.parse(payload);
  const anchor = data.findIndex((item) => item.type === "message" && item.role === "user" &&
    (textParts.safeParse(item.content).data ?? []).some((part) => {
      if (part.type !== "input_text" || !part.text) return false;
      try {
        const body: unknown = JSON.parse(part.text);
        return z.object({ serverContract: z.object({ [key]: z.literal(value) }) }).safeParse(body).success;
      } catch { return false; }
    }));
  // In a steered turn, older final items must not qualify even if the new message is later appended to the same turn.
  return anchor < 0 ? { received: false, final: "" } : { received: true, final: finalText(data.slice(0, anchor)) };
}
