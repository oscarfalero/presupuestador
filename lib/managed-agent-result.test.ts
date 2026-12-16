import { expect, it } from "vitest";
import { managedAgentFinalText } from "./managed-agent-result";

it("recovers only the saved final answer from a turn that also read the PDF with tools", () => {
  expect(managedAgentFinalText({ data: [
    { type: "message", role: "assistant", phase: "final_answer", status: "completed", content: [{ type: "output_text", text: "Subtotal: 276 €" }] },
    { type: "command_execution", status: "completed", output: "sandbox output" },
    { type: "reasoning", status: "completed" },
    { type: "message", role: "assistant", phase: "commentary", status: "completed", content: [{ type: "output_text", text: "Revisando" }] },
    { type: "message", role: "user", phase: null, status: "completed", content: [{ type: "input_text", text: "Calcula" }] },
  ] })).toBe("Subtotal: 276 €");
});
