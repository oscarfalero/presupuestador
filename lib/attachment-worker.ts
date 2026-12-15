import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { attachmentEvidence } from "./attachment-evidence.ts";
import { maxAttachmentBytes } from "./attachment-file.ts";

export const attachmentJob = z.strictObject({
  id: z.uuid(), lease: z.uuid(), kind: z.enum(["pdf", "xlsx"]),
  path: z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|xlsx)$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/), sizeBytes: z.number().int().min(1).max(maxAttachmentBytes),
  attempt: z.number().int().min(1).max(3),
}).refine((value) => value.path.split("/").at(-1) === `${value.id}.${value.kind}`);
type Job = z.infer<typeof attachmentJob>;
const parserReply = z.union([z.strictObject({ evidence: attachmentEvidence }), z.strictObject({ code: z.enum(["no_text", "unsupported", "corrupt"]) })]);
type ParserReply = z.infer<typeof parserReply>;
type Outcome = { outcome: "ok"; code: null; extracted: z.infer<typeof attachmentEvidence> } |
  { outcome: "retry"; code: "temporary" | "timeout"; extracted: null } |
  { outcome: "reject"; code: "no_text" | "unsupported" | "corrupt"; extracted: null };

export class AttachmentWorkerTimeout extends Error {}

/** A short-lived parser process, with no service credentials and a bounded runtime/output. */
export function parseInChild(kind: Job["kind"], bytes: Buffer): Promise<ParserReply> {
  const runner = fileURLToPath(new URL("../scripts/extract-assistant-attachment.ts", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", "--max-old-space-size=176", runner, kind], {
      env: { NODE_ENV: "production", TZ: "UTC" }, stdio: ["pipe", "pipe", "ignore"],
    });
    let buffer = "";
    let size = 0;
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new AttachmentWorkerTimeout()); }, 18_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part: string) => {
      size += Buffer.byteLength(part);
      if (size > 500_000) { child.kill("SIGKILL"); reject(new Error("Oversize parser result")); return; }
      buffer += part;
    });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) { reject(new Error("Parser stopped unexpectedly")); return; }
      try { resolve(parserReply.parse(JSON.parse(buffer))); }
      catch { reject(new Error("Invalid parser result")); }
    });
    // If the process closes before stdin is flushed, the close handler owns the result.
    child.stdin.on("error", () => undefined);
    child.stdin.end(bytes);
  });
}

export async function runAttachmentJob(port: {
  claim: () => Promise<unknown>;
  download: (job: Job) => Promise<Buffer | null>;
  finish: (job: Job, result: Outcome) => Promise<string>;
  parse?: typeof parseInChild;
}) {
  const claimed = await port.claim();
  if (claimed === null) return { status: "idle" };
  const job = attachmentJob.parse(claimed);
  let result: Outcome;
  try {
    const bytes = await port.download(job);
    if (!bytes || bytes.length !== job.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== job.digest) {
      result = { outcome: "reject", code: "corrupt", extracted: null };
    } else {
      const parsed = await (port.parse ?? parseInChild)(job.kind, bytes);
      result = "evidence" in parsed
        ? { outcome: "ok", code: null, extracted: parsed.evidence }
        : { outcome: "reject", code: parsed.code, extracted: null };
    }
  } catch (error) {
    result = { outcome: "retry", code: error instanceof AttachmentWorkerTimeout || (error instanceof Error && error.name === "TimeoutError") ? "timeout" : "temporary", extracted: null };
  }
  return { id: job.id, status: await port.finish(job, result), code: result.code };
}