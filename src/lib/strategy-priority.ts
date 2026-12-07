/** Ranking is a research decision, not a production approval. */
export const STRATEGY_PRIORITY_KEY = "strategy_priority_v1";
export type PriorityRecord = { id: string; revision: number; stage: string; axis: string; title?: string };
export type PriorityEntry = {
  rank: number; id: string; recordRevision: number; stage: string; axis: string; priority: string;
  why: string; next: string; revenue: string; evidence: string; cost: string; condition: string;
};
const fields = ["stage","axis","priority","why","next","revenue","evidence","cost","condition"] as const;
const validText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function isEntry(value: unknown): value is PriorityEntry {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return Number.isSafeInteger(v.rank) && Number(v.rank)>0 && validText(v.id) &&
    Number.isSafeInteger(v.recordRevision) && Number(v.recordRevision)>0 && fields.every(k => validText(v[k]));
}
export function auditStrategyPriority(raw: unknown, records: PriorityRecord[]) {
  const list = Array.isArray(raw) ? raw : [];
  const entries = list.filter(isEntry).sort((a,b)=>a.rank-b.rank);
  const map = new Map(records.map(r=>[r.id,r]));
  const duplicateIds = entries.filter((r,i)=>entries.findIndex(x=>x.id===r.id)!==i).map(r=>r.id);
  const malformed = !Array.isArray(raw) || entries.length!==list.length || entries.some((r,i)=>r.rank!==i+1);
  const rows = entries.map(entry=>{
    const record = map.get(entry.id);
    const state = !record ? "missing" as const : entry.recordRevision!==record.revision || entry.stage!==record.stage || entry.axis!==record.axis ? "stale" as const : "current" as const;
    return {...entry,title:record?.title ?? entry.id,state,actualRevision:record?.revision ?? null};
  });
  const unranked = records.filter(r=>!entries.some(e=>e.id===r.id));
  const issues = [
    ...(malformed?["順位の形式・連番に不備"]:[]),
    ...(duplicateIds.length?["候補の重複: "+duplicateIds.join(", ")]:[]),
    ...rows.filter(r=>r.state!=="current").map(r=>r.id+": "+r.state),
    ...(unranked.length?["未評価: "+unranked.map(r=>r.id).join(", ")]:[]),
  ];
  return {rows,unranked,issues,current:issues.length===0,recordCount:records.length};
}
export function assertStrategyPriority(raw: unknown, records: PriorityRecord[]) {
  const audit = auditStrategyPriority(raw,records);
  if (!audit.current) throw new Error("Priority snapshot does not match the preparation pool: "+audit.issues.join("; "));
  return audit;
}
