// Run as a separate supervisor/worker; no OpenAI or Supabase key is needed here.
import { setTimeout as delay } from "node:timers/promises";

const supplied = process.env.MANAGED_CHAT_RECOVERY_ORIGIN?.trim() || "http://127.0.0.1:3005";
const origin = new URL(supplied);
const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
const secret = process.env.MANAGED_CHAT_RECOVERY_SECRET?.trim();
const watch = process.argv.includes("--watch");
const lifecycle = process.argv.includes("--lifecycle");
const target = new URL("/api/internal/managed-chat-recovery", origin);
if (lifecycle) target.searchParams.set("lifecycle", "1");
if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
  !(origin.protocol === "https:" || (origin.protocol === "http:" && loopback)) || !secret || secret.length < 32) {
  console.error("Configure a trusted HTTPS (or local loopback) origin and a dedicated recovery secret of at least 32 characters.");
  process.exit(1);
}
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());

while (!stop.signal.aborted) {
  let wait = lifecycle ? 20_000 : 5000;
  try {
    const response = await fetch(target, {
      method: "POST", redirect: "error", headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(65_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403 || response.status === 404) {
        console.error(`Recovery is disabled or not authorized (HTTP ${response.status}).`);
        process.exitCode = 1;
        break;
      }
      throw new Error(`HTTP ${response.status}`);
    }
    const { claimed, deferred, verified, repeated, local } = await response.json();
    if (lifecycle) {
      if (!watch || claimed || local.chats || local.turns || local.prices) console.log(`Managed cleanup: ${Number(verified)} API-verified, ${Number(deferred)} deferred; ${Number(local.chats)} local chats pruned.`);
      if (repeated || local.overdue) console.warn(`Managed cleanup needs review: ${Number(repeated)} retried in this batch; ${Number(local.overdue)} overdue.`);
    } else if (!watch || claimed > 0) console.log(`Managed recovery: ${Number(claimed)} checked, ${Number(deferred)} deferred.`);
  } catch (error) {
    if (stop.signal.aborted) break;
    console.warn(`Recovery request unavailable (${error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : "connection"}).`);
    if (!watch) { process.exitCode = 1; break; }
    wait = 15_000;
  }
  if (!watch) break;
  await delay(wait, undefined, { signal: stop.signal }).catch(() => undefined);
}
