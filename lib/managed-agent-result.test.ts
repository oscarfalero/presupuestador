import { expect, it } from "vitest";
import { managedAgentFinalText, managedAgentRevisionEvidence } from "./managed-agent-result";

it("recovers only the saved final answer from a turn that also read the PDF with tools", () => {
  expect(managedAgentFinalText({ data: [
    { type: "message", role: "assistant", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "Subtotal: 276 €" }] },
    { type: "command_execution", status: "completed", output: "sandbox output" },
    { type: "reasoning", status: "completed" },
    { type: "message", role: "assistant", phase: "commentary", status: "completed", content: [{ type: "output_text", text: "Revisando" }] },
    { type: "message", role: "user", phase: null, status: "completed", content: [{ type: "input_text", text: "Calcula" }] },
  ] })).toBe("Subtotal: 276 €");
});

it("uses only final output written after the matching revision input in the provider turn", () => {
  const revisionToken = "e0000000-0000-4000-8000-000000000095";
  const user = (input: unknown) => ({ type: "message", role: "user", content: [{ type: "input_text", text: JSON.stringify(input) }] });
  const final = (text: string) => ({ type: "message", role: "assistant", phase: "final_answer", status: "completed", content: [{ type: "output_text", text }] });
  const instruction = user({ serverContract: { revisionToken }, userRequest: "Use 7 m²" });
  expect(managedAgentRevisionEvidence({ data: [instruction, final("20 m²")] }, revisionToken)).toEqual({ received: true, final: "" });
  expect(managedAgentRevisionEvidence({ data: [final("20 m²"), user({ userRequest: JSON.stringify(instruction) })] }, revisionToken))
    .toEqual({ received: false, final: "" });
  expect(managedAgentRevisionEvidence({ data: [final("7 m²"), instruction, final("20 m²")] }, revisionToken)).toEqual({ received: true, final: "7 m²" });
});
