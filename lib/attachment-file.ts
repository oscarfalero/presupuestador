export const maxAttachmentBytes = 2_500_000;
export const attachmentMime = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
export type AttachmentKind = keyof typeof attachmentMime;

export class AttachmentInputError extends Error {
  readonly status: "invalid" | "too_large" | "unsupported";
  constructor(status: AttachmentInputError["status"]) { super(status); this.status = status; }
}

export function attachmentFilename(raw: string | null) {
  if (!raw || raw.length > 2000) throw new AttachmentInputError("invalid");
  let filename;
  try { filename = decodeURIComponent(raw).normalize("NFC").trim(); }
  catch { throw new AttachmentInputError("invalid"); }
  if (!filename || filename.length > 160 || /[\p{Cc}\p{Cf}/\\]/u.test(filename)) throw new AttachmentInputError("invalid");
  return filename;
}

/** Admission only: check signatures and the bounded OOXML ZIP directory.
 * The extractor must still validate/decompress with its own limits. */
export function detectAttachment(bytes: Uint8Array): AttachmentKind {
  if (bytes.length > maxAttachmentBytes) throw new AttachmentInputError("too_large");
  const text = new TextDecoder();
  if (/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(text.decode(bytes.subarray(0, 12))) &&
      /%%EOF[\x00\t\n\f\r ]*$/.test(text.decode(bytes.subarray(-1024)))) return "pdf";
  if (spreadsheetArchive(bytes)) return "xlsx";
  throw new AttachmentInputError("unsupported");
}

export type ZipEntry = { offset: number; end: number; size: number; method: number };

export function spreadsheetArchive(bytes: Uint8Array): false | Map<string, ZipEntry> {
  if (bytes.length < 22) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (n: number) => view.getUint16(n, true);
  const u32 = (n: number) => view.getUint32(n, true);
  if (u32(0) !== 0x04034b50) return false;
  let end = bytes.length - 22;
  const last = Math.max(0, end - 65_535);
  while (end >= last && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)) end--;
  if (end < last || u16(end + 4) || u16(end + 6)) return false;
  const count = u16(end + 10);
  const start = u32(end + 16);
  if (!count || count > 512 || count !== u16(end + 8) || start + u32(end + 12) !== end) return false;

  const names = new Set<string>();
  const entries = new Map<string, ZipEntry>();
  const payloads: { start: number; end: number }[] = [];
  let cursor = start;
  let expanded = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) return false;
    const flags = u16(cursor + 8), method = u16(cursor + 10);
    const compressed = u32(cursor + 20), size = u32(cursor + 24);
    const nameSize = u16(cursor + 28), extra = u16(cursor + 30), comment = u16(cursor + 32);
    const offset = u32(cursor + 42), next = cursor + 46 + nameSize + extra + comment;
    expanded += size;
    if (next > end || offset + 30 > start || nameSize === 0 || nameSize > 512 || flags & 0x2041 ||
      ![0, 8].includes(method) || u16(cursor + 34) || (method === 0 && compressed !== size) ||
      size > 8_000_000 || expanded > 20_000_000 || size > Math.max(65_536, compressed * 200)) return false;
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameSize);
    let name;
    try { name = decoder.decode(nameBytes); } catch { return false; }
    const lower = name.toLowerCase();
    if (name.startsWith("/") || /[\p{Cc}\\:]/u.test(name) || /(^|\/)\.{1,2}(\/|$)/.test(name) || names.has(lower) ||
        /(^|\/)(vbaproject[^/]*|macrosheets)(\/|$)/.test(lower)) return false;
    names.add(lower);

    if (u32(offset) !== 0x04034b50 || u16(offset + 6) !== flags || u16(offset + 8) !== method || u16(offset + 26) !== nameSize) return false;
    if (!(flags & 8) && (u32(offset + 18) !== compressed || u32(offset + 22) !== size)) return false;
    const dataStart = offset + 30 + nameSize + u16(offset + 28);
    if (dataStart + compressed > start || !nameBytes.every((value, j) => bytes[offset + 30 + j] === value)) return false;
    entries.set(name, { offset: dataStart, end: dataStart + compressed, size, method });
    payloads.push({ start: offset, end: dataStart + compressed });
    cursor = next;
  }
  payloads.sort((a, b) => a.start - b.start);
  return cursor === end && payloads.every((range, i) => i === 0 || range.start >= payloads[i - 1].end) &&
    names.has("[content_types].xml") && names.has("_rels/.rels") && names.has("xl/workbook.xml") ? entries : false;
}