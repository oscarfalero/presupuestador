import { setTimeout as pause } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { runAttachmentJob } from "../lib/attachment-worker.ts";

async function main() {
  const url = process.env.ATTACHMENT_WORKER_SUPABASE_URL;
  const secret = process.env.ATTACHMENT_WORKER_SERVICE_ROLE_KEY;
  if (!url || !secret) throw new Error("Missing worker configuration");
  const base = new URL(url);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)))) {
    throw new Error("Expected a Supabase HTTPS origin or a loopback origin");
  }
  const client = createClient(base.origin, secret, { auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } });
  let stop = false;
  process.once("SIGINT", () => { stop = true; });
  process.once("SIGTERM", () => { stop = true; });
  const watch = process.argv.includes("--watch");
  do {
    try {
      const result = await runAttachmentJob({
        async claim() {
          const { data, error } = await client.rpc("claim_assistant_attachment").abortSignal(AbortSignal.timeout(10_000));
          if (error) throw new Error("Queue claim failed");
          return data;
        },
        async download(job) {
          // job.path has already been checked against the exact bucket layout.
          const path = job.path.split("/").map(encodeURIComponent).join("/");
          const response = await fetch(new URL(`/storage/v1/object/assistant-attachments/${path}`, base), {
            headers: { apikey: secret, Authorization: `Bearer ${secret}` }, redirect: "error", signal: AbortSignal.timeout(16_000),
          });
          if (response.status === 404) return null;
          if (!response.ok || !response.body) throw new Error("Private storage download failed");
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let length = 0;
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) return Buffer.concat(chunks, length);
              length += part.value.byteLength;
              if (length > job.sizeBytes) return null;
              chunks.push(part.value);
            }
          } finally { await reader.cancel().catch(() => undefined); }
        },
        async finish(job, result) {
          const { data, error } = await client.rpc("finish_assistant_attachment", {
            p_id: job.id, p_lease: job.lease, p_outcome: result.outcome, p_code: result.code, p_extracted: result.extracted,
          }).abortSignal(AbortSignal.timeout(10_000));
          if (error || !["completed", "retry", "failed", "stale_lease"].includes(data)) throw new Error("Queue finish failed");
          return data;
        },
      });
      if (!watch || result.status !== "idle") process.stdout.write(`${JSON.stringify(result)}\n`);
      if (watch && result.status === "idle" && !stop) await pause(2500);
    } catch (error) {
      if (!watch) throw error;
      process.stderr.write("Attachment worker failed to contact or update the queue. Retrying.\n");
      if (!stop) await pause(5000);
    }
  } while (watch && !stop);
}

void main().catch(() => { process.stderr.write("Attachment worker failed. Check its configuration and queue connectivity.\n"); process.exitCode = 1; });