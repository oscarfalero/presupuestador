import { extractAttachment, AttachmentExtractionError } from "../lib/attachment-extract.ts";
import { maxAttachmentBytes } from "../lib/attachment-file.ts";

async function main() {
  const kind = process.argv[2];
  if (kind !== "pdf" && kind !== "xlsx") throw new AttachmentExtractionError("unsupported");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > maxAttachmentBytes) throw new AttachmentExtractionError("unsupported");
    chunks.push(bytes);
  }
  return { evidence: await extractAttachment(kind, Buffer.concat(chunks, length)) };
}

void main().then((result) => process.stdout.write(JSON.stringify(result)), (error: unknown) => {
  process.stdout.write(JSON.stringify({ code: error instanceof AttachmentExtractionError ? error.code : "corrupt" }));
});
