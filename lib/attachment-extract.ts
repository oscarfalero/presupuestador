import { inflateRawSync } from "node:zlib";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { z } from "zod";
import { detectAttachment, spreadsheetArchive, type AttachmentKind } from "./attachment-file.ts";
import { attachmentEvidence, pdfPage, xlsxCell, type AttachmentEvidence } from "./attachment-evidence.ts";

export class AttachmentExtractionError extends Error {
  readonly code: "no_text" | "unsupported" | "corrupt";
  constructor(code: AttachmentExtractionError["code"]) { super(code); this.code = code; }
}
const unsupported = () => new AttachmentExtractionError("unsupported");
const corrupt = () => new AttachmentExtractionError("corrupt");
const noText = () => new AttachmentExtractionError("no_text");
const maxEvidenceLength = 90_000;

export async function extractAttachment(kind: AttachmentKind, data: Uint8Array): Promise<AttachmentEvidence> {
  try { if (detectAttachment(data) !== kind) throw unsupported(); }
  catch { throw unsupported(); }
  try {
    const result = kind === "pdf" ? await extractPdf(data) : extractWorkbook(data);
    if (JSON.stringify(result).length > maxEvidenceLength) throw unsupported();
    const parsed = attachmentEvidence.safeParse(result);
    if (!parsed.success) throw corrupt();
    return parsed.data;
  } catch (error) {
    if (error instanceof AttachmentExtractionError) throw error;
    if (error instanceof Error && error.name === "PasswordException") throw unsupported();
    throw corrupt();
  }
}

async function extractPdf(data: Uint8Array): Promise<AttachmentEvidence> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Bytes only. No rendering, scripting, external assets, hyperlinks, or OCR.
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0, stopAtErrors: true,
    useWorkerFetch: false, useWasm: false, useSystemFonts: false, disableFontFace: true });
  const pages: z.infer<typeof pdfPage>[] = [];
  let length = 0;
  try {
    const document = await task.promise;
    if (document.numPages > 30) throw unsupported();
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      try {
        const reader = page.streamTextContent().getReader();
        let text = "";
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            for (const item of chunk.value.items) if ("str" in item) {
              text += item.str + (item.hasEOL ? "\n" : " ");
              if (text.length > 16_000) throw unsupported();
            }
          }
        } finally { await reader.cancel().catch(() => undefined); }
        const trimmed = text.replace(/[^\S\n]+$/gm, "").trim();
        if (trimmed) {
          length += trimmed.length;
          if (length > maxEvidenceLength) throw unsupported();
          pages.push({ page: number, text: trimmed });
        }
      } finally { page.cleanup(); }
    }
  } finally { await task.destroy(); }
  if (!pages.length) throw noText();
  return { kind: "pdf", pages };
}

type Handlers = { open?: (tag: SaxesTagNS) => void; close?: (tag: SaxesTagNS) => void; text?: (text: string) => void };
function parseXml(xml: string, handlers: Handlers) {
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  parser.on("doctype", () => { throw unsupported(); });
  parser.on("opentag", (tag) => { if (++depth > 40) throw unsupported(); handlers.open?.(tag); });
  parser.on("closetag", (tag) => { handlers.close?.(tag); depth--; });
  parser.on("text", (text) => handlers.text?.(text));
  parser.on("cdata", (text) => handlers.text?.(text));
  parser.write(xml).close();
}

const plainAttribute = (tag: SaxesTagNS, name: string) => tag.attributes[name]?.value;
const relationshipId = (tag: SaxesTagNS) => Object.values(tag.attributes).find((attribute) =>
  attribute.local === "id" && (attribute.uri === "http://schemas.openxmlformats.org/officeDocument/2006/relationships" ||
    attribute.uri === "http://purl.oclc.org/ooxml/officeDocument/relationships"))?.value;

function extractWorkbook(data: Uint8Array): AttachmentEvidence {
  const entries = spreadsheetArchive(data);
  if (!entries) throw unsupported();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function read(name: string, limit: number) {
    const entry = entries && entries.get(name);
    if (!entry || entry.size > limit || entry.size === 0) throw unsupported();
    const compressed = data.subarray(entry.offset, entry.end);
    const bytes = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: entry.size });
    if (bytes.length !== entry.size) throw corrupt();
    return decoder.decode(bytes);
  }
  const sheets: { name: string; id: string }[] = [];
  parseXml(read("xl/workbook.xml", 100_000), { open(tag) {
    if (tag.local !== "sheet") return;
    const name = plainAttribute(tag, "name"), id = relationshipId(tag);
    if (!name || name.length > 31 || !id || sheets.some((sheet) => sheet.name === name)) throw corrupt();
    if (sheets.length >= 12) throw unsupported();
    sheets.push({ name, id });
  } });
  const paths = new Map<string, string>();
  parseXml(read("xl/_rels/workbook.xml.rels", 100_000), { open(tag) {
    if (tag.local !== "Relationship" || !plainAttribute(tag, "Type")?.endsWith("/worksheet")) return;
    const id = plainAttribute(tag, "Id"), target = plainAttribute(tag, "Target");
    if (!id || !target || paths.has(id)) throw corrupt();
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    if (plainAttribute(tag, "TargetMode") === "External" || !/^xl\/worksheets\/[a-zA-Z0-9_-]+\.xml$/.test(path)) throw unsupported();
    paths.set(id, path);
  } });

  const shared: string[] = [];
  if (entries.has("xl/sharedStrings.xml")) {
    let value = "", text = false, inString = false, phonetic = false;
    parseXml(read("xl/sharedStrings.xml", 1_000_000), {
      open(tag) { if (tag.local === "si") { value = ""; inString = true; }
        if (tag.local === "rPh") phonetic = true;
        if (tag.local === "t") text = inString && !phonetic; },
      text(part) { if (text) value += part; if (value.length > 8000) throw unsupported(); },
      close(tag) { if (tag.local === "t") text = false; if (tag.local === "rPh") phonetic = false;
        if (tag.local === "si") { if (shared.length >= 20_000) throw unsupported(); shared.push(value); inString = false; } },
    });
  }

  const cells: z.infer<typeof xlsxCell>[] = [];
  let skippedFormulas = 0;
  let cumulative = 0;
  for (const sheet of sheets) {
    const path = paths.get(sheet.id);
    if (!path) throw unsupported();
    const seen = new Set<string>();
    let current: { cell: string; type: string; text: string; formula: boolean } | null = null;
    let capture = false, phonetic = false;
    parseXml(read(path, 2_500_000), {
      open(tag) {
        if (tag.local === "c") {
          const cell = plainAttribute(tag, "r");
          if (current || !cell || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cell) || seen.has(cell)) throw corrupt();
          seen.add(cell);
          current = { cell, type: plainAttribute(tag, "t") ?? "n", text: "", formula: false };
        } else if (current && tag.local === "f") current.formula = true;
        else if (tag.local === "rPh") phonetic = true;
        else if (current && !phonetic && (tag.local === "v" || (tag.local === "t" && current.type === "inlineStr"))) capture = true;
      },
      text(part) { if (current && capture && !current.formula) { current.text += part; if (current.text.length > 8000) throw unsupported(); } },
      close(tag) {
        if (tag.local === "v" || tag.local === "t") capture = false;
        if (tag.local === "rPh") phonetic = false;
        if (tag.local !== "c" || !current) return;
        if (current.formula) skippedFormulas++;
        else {
          const value = cellValue(current.type, current.text, shared);
          if (value !== undefined) {
            cumulative += String(value).length + sheet.name.length + current.cell.length;
            if (cumulative > 65_000 || cells.length >= 1200) throw unsupported();
            cells.push({ sheet: sheet.name, cell: current.cell, value });
          }
        }
        current = null;
        capture = false;
      },
    });
  }
  if (!cells.length) throw noText();
  return { kind: "xlsx", cells, skippedFormulas };
}

function cellValue(type: string, raw: string, shared: string[]) {
  const text = raw.trim();
  if (!text || type === "e") return;
  if (type === "s") {
    if (!/^\d+$/.test(text) || shared[Number(text)] === undefined) throw corrupt();
    return shared[Number(text)].trim() || undefined;
  }
  if (type === "b") {
    if (text !== "0" && text !== "1") throw corrupt();
    return text === "1";
  }
  if (type === "n") {
    const value = Number(text);
    if (!Number.isFinite(value)) throw corrupt();
    return value;
  }
  if (["inlineStr", "str", "d"].includes(type)) return text;
  throw unsupported();
}
