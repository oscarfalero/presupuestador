import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { extractAttachment } from "./attachment-extract";
import { parseInChild } from "./attachment-worker";

function pdf(pages: (string | null)[]) {
  const contents = pages.flatMap((text, index) => {
    const stream = text === null ? "" : `BT /F1 14 Tf 50 700 Td (${text}) Tj ET`;
    return [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
  });
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", ...contents];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(body + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`);
}

describe("attachment evidence", () => {
  it("retains PDF page numbers, including a gap for a page without text", async () => {
    expect(await extractAttachment("pdf", pdf(["Paredes 18 m2", null, "Techo 8 m2"]))).toEqual({ kind: "pdf", pages: [
      { page: 1, text: "Paredes 18 m2" }, { page: 3, text: "Techo 8 m2" },
    ] });
  });

  it("reports PDF files without text instead of attempting OCR", async () => {
    await expect(extractAttachment("pdf", pdf([null]))).rejects.toMatchObject({ code: "no_text" });
  });

  it("runs the actual parser in a credential-free child process", async () => {
    expect(await parseInChild("pdf", pdf(["Pintura 18 m2"]))).toEqual({ evidence: { kind: "pdf", pages: [{ page: 1, text: "Pintura 18 m2" }] } });
  }, 24_000);

  it("keeps worksheet/cell provenance, ignores cached formulas and does not dereference hyperlinks", async () => {
    const book = new ExcelJS.Workbook();
    const first = book.addWorksheet("Mediciones");
    first.getCell("B3").value = "Paredes";
    first.getCell("C3").value = 18.5;
    first.getCell("D3").value = { formula: "C3+1", result: 19.5 };
    first.getCell("E3").value = { text: "Etiqueta local", hyperlink: "https://example.test/never-fetch" };
    book.addWorksheet("Techos").getCell("A9").value = true;
    const result = await extractAttachment("xlsx", Buffer.from(await book.xlsx.writeBuffer()));
    expect(result).toEqual({ kind: "xlsx", skippedFormulas: 1, cells: [
      { sheet: "Mediciones", cell: "B3", value: "Paredes" }, { sheet: "Mediciones", cell: "C3", value: 18.5 },
      { sheet: "Mediciones", cell: "E3", value: "Etiqueta local" }, { sheet: "Techos", cell: "A9", value: true },
    ] });
  });
});
