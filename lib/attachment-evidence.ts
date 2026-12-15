import { z } from "zod";

export const pdfPage = z.strictObject({ page: z.number().int().min(1).max(30), text: z.string().min(1).max(16_000) });
export const xlsxCell = z.strictObject({ sheet: z.string().min(1).max(31), cell: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/),
  value: z.union([z.string().min(1).max(8_000), z.number(), z.boolean()]) });
export const attachmentEvidence = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pdf"), pages: z.array(pdfPage).min(1).max(30) }),
  z.strictObject({ kind: z.literal("xlsx"), cells: z.array(xlsxCell).min(1).max(1200), skippedFormulas: z.number().int().min(0) }),
]);
export type AttachmentEvidence = z.infer<typeof attachmentEvidence>;

/** A bounded projection that preserves a citation for every excerpt sent. */
export function evidenceForAssistant(evidence: AttachmentEvidence) {
  const rows = evidence.kind === "pdf" ? evidence.pages.map(({ page, text }) => ({ source: `PDF p. ${page}`, value: text })) :
    evidence.cells.map(({ sheet, cell, value }) => ({ source: `${sheet}!${cell}`, value }));
  const excerpts: typeof rows = [];
  let length = 0;
  let shortened = false;
  for (const row of rows) {
    const value = typeof row.value === "string" ? row.value.slice(0, 4000) : row.value;
    length += row.source.length + String(value).length;
    if (length > 18_000 || excerpts.length >= 180) { shortened = true; break; }
    if (value !== row.value) shortened = true;
    excerpts.push({ source: row.source, value });
  }
  return { excerpts, shortened };
}