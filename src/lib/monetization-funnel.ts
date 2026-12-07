/** Reach and conversion are separate observations. Missing is never zero. */
export type FunnelMetrics = {
  published_replies?: unknown;
  parent_post_impressions?: unknown;
  reply_impressions?: unknown;
  clicks?: unknown;
  conversions?: unknown;
  revenue?: unknown;
};

export function observedCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && Number.isInteger(value) ? value : null;
}

export function observedRevenue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function observedRatio(numerator: unknown, denominator: unknown): number | null {
  const n = observedCount(numerator);
  const d = observedCount(denominator);
  return n !== null && d !== null && d > 0 ? n / d : null;
}

/** Do not pool rates: existing aggregate counters lack matching reporting periods and attribution. */
export function summarizeFunnelCoverage(metrics: Array<FunnelMetrics | undefined>) {
  const published = metrics.filter(m => (observedCount(m?.published_replies) ?? 0) > 0);
  const coverage = (key: "parent_post_impressions" | "reply_impressions" | "clicks" | "conversions") => {
    const values = published.map(m => observedCount(m?.[key])).filter((n): n is number => n !== null);
    return { known: values.length, total: published.length, observedSum: values.length ? values.reduce((a,b) => a+b,0) : null };
  };
  return { publishedOfferCount: published.length, parentImpressions: coverage("parent_post_impressions"), replyImpressions: coverage("reply_impressions"), clicks: coverage("clicks"), conversions: coverage("conversions") };
}
