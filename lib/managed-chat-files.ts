import { AttachmentInputError, attachmentFilename, detectAttachment, maxAttachmentBytes } from "./attachment-file";

export const managedMaxFiles = 3;
export const managedMaxTotalBytes = 3_500_000;

export function managedFileKind(bytes: Uint8Array) {
  if (bytes.length > maxAttachmentBytes) throw new AttachmentInputError("too_large");
  if (bytes.length > 16 && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n)) return "png";
  if (bytes.length > 8 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return "jpg";
  return detectAttachment(bytes);
}

export async function managedChatFiles(files: File[], turnId: string) {
  if (files.length > managedMaxFiles || files.reduce((total, file) => total + file.size, 0) > managedMaxTotalBytes || files.some((file) => file.size > maxAttachmentBytes)) {
    throw new AttachmentInputError("too_large");
  }
  return Promise.all(files.map(async (file, index) => {
    const name = attachmentFilename(encodeURIComponent(file.name));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = managedFileKind(bytes);
    return { name, kind, path: `/workspace/${turnId}-${index + 1}.${kind}`, type: "inline" as const, data: Buffer.from(bytes).toString("base64") };
  }));
}