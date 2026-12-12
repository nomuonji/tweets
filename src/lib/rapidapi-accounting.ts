// The monthly reservation counter is a conservative local budget, not provider billing.
export const RAPID_API_PURPOSES = ["timeline_initial", "timeline_retry", "timeline_fallback", "search_top", "search_latest", "unclassified"] as const;
export type RapidApiPurpose = typeof RAPID_API_PURPOSES[number];
export type RapidApiOutcome = "http_success" | "http_failure";
type Bucket = { reserved: number; http_success: number; http_failure: number };
type Usage = { month?: string; count?: number; breakdown?: Partial<Record<RapidApiPurpose, Bucket>> };
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
export function timelinePurpose(endpointIndex: number, attempt: number): RapidApiPurpose {
  return attempt > 1 ? "timeline_retry" : endpointIndex > 0 ? "timeline_fallback" : "timeline_initial";
}
export function terminalRapidApiStatus(status?: number): boolean {
  return status === 401 || status === 403 || status === 429;
}
export function readRapidApiUsage(data: Usage | undefined, month: string) {
  const current = data?.month === month ? data : undefined;
  const buckets = Object.fromEntries(RAPID_API_PURPOSES.map(purpose => {
    const b = current?.breakdown?.[purpose];
    const reserved = count(b?.reserved);
    const http_success = Math.min(reserved, count(b?.http_success));
    const http_failure = Math.min(reserved - http_success, count(b?.http_failure));
    return [purpose, { reserved, http_success, http_failure }];
  })) as Record<RapidApiPurpose, Bucket>;
  const total = count(current?.count);
  const attributed = Object.values(buckets).reduce((sum, b) => sum + b.reserved, 0);
  return { month, count: total, buckets, unattributed: Math.max(0, total - attributed),
    outcomeUnknown: Math.max(0, total - Object.values(buckets).reduce((sum, b) => sum + b.http_success + b.http_failure, 0)),
    accountingConsistent: attributed <= total, providerBillingVerified: false as const };
}
export function reserveUsage(data: Usage | undefined, month: string, purpose: RapidApiPurpose) {
  const state = readRapidApiUsage(data, month);
  state.buckets[purpose].reserved++;
  return { month, count: state.count + 1, breakdown: state.buckets };
}
export function completeUsage(data: Usage | undefined, month: string, purpose: RapidApiPurpose, outcome: RapidApiOutcome) {
  if (data?.month !== month) return null; // a late response must not change the new month's budget
  const state = readRapidApiUsage(data, month);
  const bucket = state.buckets[purpose];
  if (bucket.http_success + bucket.http_failure >= bucket.reserved) return null;
  bucket[outcome]++;
  return { breakdown: state.buckets };
}
