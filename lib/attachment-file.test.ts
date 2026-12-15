import ExcelJS from "exceljs";
import { beforeAll, describe, expect, it } from "vitest";
import { attachmentFilename, detectAttachment, maxAttachmentBytes } from "./attachment-file";

let spreadsheet: Buffer;
beforeAll(async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Mediciones").addRow(["Paredes", 18]);
  spreadsheet = Buffer.from(await workbook.xlsx.writeBuffer());
});

function replaceZipName(name: string) {
  const bytes = Buffer.from(spreadsheet);
  const original = "xl/workbook.xml";
  expect(name).toHaveLength(original.length);
  let offset = bytes.indexOf(original);
  while (offset >= 0) {
    bytes.write(name, offset);
    offset = bytes.indexOf(original, offset + name.length);
  }
  return bytes;
}

describe("attachment admission", () => {
  it("recognizes PDF and real Excel OOXML by bytes, not by filename", () => {
    expect(detectAttachment(Buffer.from("%PDF-1.7\ntrailer\n%%EOF\n"))).toBe("pdf");
    expect(detectAttachment(spreadsheet)).toBe("xlsx");
    expect(() => detectAttachment(Buffer.from("%PDF-1.7\ntruncated"))).toThrow("unsupported");
    expect(() => detectAttachment(new Uint8Array(maxAttachmentBytes + 1))).toThrow("too_large");
  });

  it("rejects unrelated ZIPs, macros, path traversal and oversized declared entry sizes", () => {
    expect(() => detectAttachment(replaceZipName("xl/workbook.zip"))).toThrow("unsupported");
    expect(() => detectAttachment(replaceZipName("../workbook.xml"))).toThrow("unsupported");
    expect(() => detectAttachment(replaceZipName("vbaproject1.bin"))).toThrow("unsupported");
    const oversized = Buffer.from(spreadsheet);
    const directoryStart = oversized.readUInt32LE(oversized.length - 6);
    oversized.writeUInt32LE(9_000_000, directoryStart + 24);
    expect(() => detectAttachment(oversized)).toThrow("unsupported");
  });

  it("treats the filename as an untrusted display label only", () => {
    expect(attachmentFilename("Medici%C3%B3n.xlsx")).toBe("Medición.xlsx");
    for (const name of ["..%2Fmediciones.xlsx", "folder%5Cx.pdf", "f%00.pdf", "%C0", "%E2%80%AEabc", null]) {
      expect(() => attachmentFilename(name)).toThrow("invalid");
    }
  });
});
