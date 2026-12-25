/**
 * Scheduled refill for the existing Buzz Relay workflow. The Portal issues the
 * same short-lived grant used by the interactive Writer. Publication is never
 * invoked here. The Relay owns the exact-copy save and receipts.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adminDb } from "@/lib/firebase/admin";
import { getCharacterVersion } from "@/lib/character-version";
import { isPublishingEnabled } from "@/lib/account-gates";
import { getOpenDraftInventory } from "@/lib/services/firestore.server";
import { lightweightWriterGap } from "@/lib/services/draft-service";
import { stageLightweightWriter, getLightweightWriterPacket, writerPacketId } from "@/lib/services/lightweight-writer-ingress";
import { requestGemini } from "@/lib/gemini/client";

const SCHEDULE = "30 1,5,11,19 * * *";
const PORTAL = "https://my-portal-agent.netlify.app/internal/tweets-writer-run";
const statePath = join(process.env.RUNNER_TEMP || "/tmp", "tweets-writer-run.json");
type State = { runId: string; packets: string[]; errors: string[] };
async function save(s: State) { await writeFile(statePath, JSON.stringify(s), { mode: 0o600 }); }
async function portal(body: unknown) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL || "");
  url.searchParams.set("audience", "my-portal:tweets-writer:v1");
  const tokenResponse = await fetch(url, {
    headers: { Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    signal: AbortSignal.timeout(10000),
  });
  if (!tokenResponse.ok) throw Error("GitHub identity unavailable");
  const token = (await tokenResponse.json() as { value?: string }).value;
  if (!token) throw Error("GitHub identity missing");
  const response = await fetch(PORTAL, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error("Portal writer request rejected (" + response.status + ")");
  return await response.json() as any;
}
function slotKey() {
  const now = new Date(Date.now() + 9 * 3600000);
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  const slots = ["04:30", "10:30", "14:30", "20:30"];
  const slot = slots.filter(s => {
    const [h,m] = s.split(":").map(Number);
    const offset = minute - h * 60 - m;
    return offset >= -10 && offset < 120;
  }).at(-1);
  if (!slot) throw Error("No current refill slot");
  return now.toISOString().slice(0,10) + "@" + slot;
}
async function stage() {
  const inventory = await getOpenDraftInventory();
  const accounts = await adminDb.collection("accounts").get();
  const candidates = accounts.docs.flatMap(doc => {
    const a = doc.data();
    if (a.platform !== "threads" || !isPublishingEnabled(a as any)) return [];
    const version = getCharacterVersion(a);
    const open = (inventory.get(doc.id) || []).filter(d => getCharacterVersion(d) === version);
    const gap = lightweightWriterGap(open.length);
    return gap > 0 ? [{ id: doc.id, a, version, open, count: Math.min(5, gap) }] : [];
  }).sort((x,y) => x.open.length-y.open.length || x.id.localeCompare(y.id)).slice(0,4);
  const claim = await portal({ action: "claim", slotKey: slotKey() });
  if (!claim.claimed) { console.log("Refill slot already claimed"); return; }
  if (!claim.runId || !claim.writerGrant) throw Error("Writer grant missing");
  const state: State = { runId: claim.runId, packets: [], errors: [] };
  await save(state);
  for (const c of candidates) {
    try {
      const min = Number(c.a.minPostLength) || 1;
      const max = Math.min(Number(c.a.maxPostLength) || 500, 500);
      const prompt = [
        "Write " + c.count + " original Threads drafts for this account. Return JSON only: {\"drafts\":[{\"text\":\"...\"}]}",
        "Follow the current character concept and its language, voice, topic mix and prohibitions. Each text must be " + min + "–" + max + " characters.",
        "No invented personal experiences, quotes, statistics or citations. Keep adult themes non-explicit and respect consent.",
        "Use different concrete angles. Avoid repeating these existing drafts: " + JSON.stringify(c.open.map(d => d.text)),
        "Character concept: " + String(c.a.concept || ""),
        "Optional focus: " + String(c.a.writerHint || ""),
      ].join("\n");
      const response = await requestGemini(prompt, undefined, { timeoutMs: 30000, maxDemandRetries: 0 }) as any;
      const raw = response?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("") || "";
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed.drafts) || parsed.drafts.length !== c.count) throw Error("Invalid draft count");
      const drafts = parsed.drafts.map((d: any) => ({ text: typeof d.text === "string" ? d.text.trim() : "" }));
      if (drafts.some((d: {text:string}) => d.text.length < min || d.text.length > max) ||
          new Set(drafts.map((d: {text:string}) => d.text)).size !== drafts.length) throw Error("Invalid draft length or duplicates");
      const packetId = writerPacketId(state.runId, c.id);
      state.packets.push(packetId);
      await save(state);
      await stageLightweightWriter({ writerGrant: claim.writerGrant, accountId: c.id, characterVersion: c.version, drafts });
      console.log("Staged", c.id, drafts.length);
    } catch {
      state.errors.push(c.id + ": generation or staging failed");
      await save(state);
      console.error("Refill failed for", c.id);
    }
  }
}
async function finish() {
  let state: State;
  try { state = JSON.parse(await readFile(statePath, "utf8")); }
  catch { console.log("No claimed refill to finish"); return; }
  const tracked: any[] = [];
  for (const packetId of state.packets) {
    try { tracked.push(await getLightweightWriterPacket(packetId)); }
    catch { tracked.push({ packetId, status: "readback_failed", verifiedDraftIds: [] }); }
  }
  const ids = Array.from(new Set<string>(tracked.flatMap(p => p.verifiedDraftIds || [])));
  const pending = tracked.filter(p => p.status !== "completed").map(p => p.packetId);
  const ok = state.errors.length === 0 && pending.length === 0 && (ids.length > 0 || state.packets.length === 0);
  const result = {
    newDraftCount: ids.length, newDraftIds: ids, carriedOverDraftIds: [],
    stagedPacketIds: state.packets, pendingPacketIds: pending, trackedBatches: tracked,
    outcome: ok ? "completed" : "failed", blockers: state.errors, publishedCount: 0,
  };
  const response = await portal({ action: "finish", runId: state.runId, status: ok ? "completed" : "failed",
    resultSummary: "Relay verified " + ids.length + " drafts; pending " + pending.length,
    validation: "Exact packet receipts checked against D1", result });
  if (!response.changed) throw Error("Run was already closed");
  console.log("Refill result", JSON.stringify({ verified: ids.length, pending: pending.length, errors: state.errors.length }));
  if (!ok) throw Error("Refill incomplete");
}
if (process.env.GITHUB_EVENT_NAME !== "schedule" || process.env.REFILL_SCHEDULE !== SCHEDULE) {
  throw Error("Refill requires the scheduled Relay workflow");
}
(process.argv[2] === "finish" ? finish() : stage()).catch(() => {
  console.error("Scheduled refill failed; inspect the Relay and Portal ledger");
  process.exitCode = 1;
});
