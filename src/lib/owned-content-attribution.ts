const UTM_KEYS = ["utm_source","utm_medium","utm_campaign","utm_content"] as const;
function safeUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}
const samePairs = (a: URLSearchParams,b: URLSearchParams) =>
  JSON.stringify(Array.from(a.entries()).sort()) === JSON.stringify(Array.from(b.entries()).sort());
export function findOwnedContentUrl(copy: string, canonical: string): string | null {
  const target = safeUrl(canonical);
  if (!target) return null;
  for (const match of Array.from(copy.matchAll(/https?:\/\/[^\s<>"']+/g))) {
    const raw=match[0];
    const url=safeUrl(raw);
    if (!url || url.origin !== target.origin || url.pathname !== target.pathname || url.hash !== target.hash) continue;
    const actual=new URLSearchParams(url.search);
    for(const key of UTM_KEYS) {
      if(!target.searchParams.has(key)) {
        if(actual.getAll(key).length>1) { actual.append("__invalid_utm","1"); }
        actual.delete(key);
      }
    }
    if(samePairs(actual,target.searchParams)) return raw;
  }
  return null;
}
export function makeOwnedCampaignUrl(canonical: string, platform: "threads"|"x", account: string, candidate: string): string {
  const url=safeUrl(canonical);
  if(!url || url.protocol !== "https:" || !/^[a-zA-Z0-9_.-]{1,100}$/.test(account) || !/^[a-zA-Z0-9_.-]{1,181}$/.test(candidate)) throw Error("Invalid owned-content campaign identity");
  for(const key of UTM_KEYS) if(url.searchParams.has(key)) throw Error("Canonical owned URL already has campaign parameters");
  url.searchParams.set("utm_source",platform);
  url.searchParams.set("utm_medium","social");
  url.searchParams.set("utm_campaign","owned_"+account);
  url.searchParams.set("utm_content",candidate);
  return url.href;
}

export type OwnedCampaignStatus = "tracked" | "missing_identity" | "destination_mismatch" | "campaign_mismatch";

// A matching destination alone cannot identify the referring post in analytics.
// Compare the reviewed run/candidate identity and every campaign parameter.
export function ownedCampaignStatus(
  copy: string, canonical: string, platform: "threads"|"x", account: string,
  runId?: string, candidateId?: string,
): OwnedCampaignStatus {
  if (!runId || !/^[a-z0-9][a-z0-9_-]{7,79}$/i.test(runId) ||
      !candidateId || !/^[a-z0-9_.-]{1,100}$/i.test(candidateId) ||
      !/^[a-z0-9_.-]{1,100}$/i.test(account)) return "missing_identity";
  if (typeof copy !== "string" || typeof canonical !== "string" || (platform !== "threads" && platform !== "x")) return "destination_mismatch";
  const actual = findOwnedContentUrl(copy, canonical);
  if (!actual) return "destination_mismatch";
  let expected: URL;
  try {
    expected = new URL(makeOwnedCampaignUrl(canonical, platform, account, runId + "." + candidateId));
  } catch {
    return "destination_mismatch";
  }
  const actualUrl = new URL(actual);
  return samePairs(actualUrl.searchParams, expected.searchParams) ? "tracked" : "campaign_mismatch";
}

export function assertOwnedCampaign(
  copy: string, canonical: string, platform: "threads"|"x", account: string,
  runId?: string, candidateId?: string,
) {
  const status = ownedCampaignStatus(copy, canonical, platform, account, runId, candidateId);
  if (status !== "tracked") {
    throw Error("Owned-content draft requires the exact reviewed run/candidate UTM campaign; rebuild and review the copy: " + status);
  }
}

export function emptyOwnedCampaignCoverage() {
  return { tracked: 0, missing_identity: 0, destination_mismatch: 0, campaign_mismatch: 0 };
}
