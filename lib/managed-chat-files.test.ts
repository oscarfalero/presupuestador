import { describe, expect, it } from "vitest";
import { managedAgentFixture } from "./managed-agent-fixture";
import { managedChatFiles, managedFileKind } from "./managed-chat-files";

const turnId = "a0000000-0000-4000-8000-000000000087";
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0]);

describe("managed-agent file admission", () => {
  it("preserves original file bytes, derives formats, and never uses a file name as a sandbox path", async () => {
    const pdf = managedAgentFixture();
    const bytes = new Uint8Array(pdf);
    const files = await managedChatFiles([new File([bytes], "mediciones.pdf"), new File([png], "foto.pdf")], turnId);
    expect(files.map(({ name, path }) => [name, path])).toEqual([
      ["mediciones.pdf", `/workspace/${turnId}-1.pdf`], ["foto.pdf", `/workspace/${turnId}-2.png`],
    ]);
    expect(files[0].data).toBe(pdf.toString("base64"));
    expect(files[1].data).toBe(Buffer.from(png).toString("base64"));
  });

  it("rejects an unsupported signature despite a matching extension and enforces a combined size limit", async () => {
    expect(() => managedFileKind(new TextEncoder().encode("not a photograph"))).toThrow("unsupported");
    const bytes = new Uint8Array(1_800_000);
    await expect(managedChatFiles([new File([bytes], "a.pdf"), new File([bytes], "b.pdf")], turnId)).rejects.toThrow("too_large");
  });
});
