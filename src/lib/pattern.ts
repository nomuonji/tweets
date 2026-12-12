import type { ContentInsight, PostMetrics } from "@/lib/types";

export interface PostPattern {
  hook: string;
  structure: string;
  reaction_reason: string;
}

export interface PatternStat {
  structure: string;
  count: number;
  avgEngagementRate: number | null;
  medianEngagementRate: number | null;
  medianImpressions: number;
  /** Same-account, same-age exposure median for this structure / account median. */
  medianExposureLift?: number | null;
  /** Maximum observed exposure / same-account median; descriptive, not causal. */
  maxExposureLift?: number | null;
  /** Count of posts observed at >=3x the account baseline (screening only). */
  outliersAtLeast3x?: number;
  totalImpressions: number;
  totalLikes: number | null;
  totalReplies: number | null;
  totalReposts: number | null;
}

export interface PatternAnalysis {
  account_id: string;
  character_version?: number;
  accountMedianEngagementRate: number | null;
  accountMedianImpressions: number | null;
  measurementWindow: "24h" | "48h" | "72h";
  measurementBasis?: "fixed_age_snapshot" | "fetched_at_age_matched" | "mixed_exact_snapshot_and_fetched_at";
  cohortAgeHours?: { min: number; max: number };
  exposureMetric: "views" | "impressions";
  patterns: PatternStat[];
  analyzedPosts: number;
  updatedAt: string;
  /** LLM-extracted content-level learnings (topics, traits, experiments). */
  content_insights?: ContentInsight;
}

/** Weighted interaction rate after exposure. Missing exposure stays unknown. */
export function engagementRate(metrics: PostMetrics): number | null {
  if (
    metrics.impressions === null ||
    metrics.impressions === undefined ||
    !Number.isFinite(metrics.impressions) ||
    metrics.impressions <= 0
  ) {
    return null;
  }
  if (metrics.reaction_counters_missing?.some(k => k !== "quotes")) return null;
  const interactions =
    (metrics.likes ?? 0) +
    (metrics.replies ?? 0) * 2 +
    (metrics.reposts_or_rethreads ?? 0) * 3;
  return interactions / metrics.impressions;
}

export function extractPattern(text: string): PostPattern {
  const normalized = text.replace(/\s+/g, " ").trim();
  const hook = normalized.slice(0, 60);
  const structure = text.includes("？") || text.includes("?")
    ? "問いかけで始める"
    : /\d+\s*[.)、]/.test(text)
      ? "番号付きの整理"
      : text.includes("しかし") || text.includes("でも") || text.includes("なのに") ||
        text.includes("一方") || text.includes("だけど") || text.includes("けど")
        ? "常識との対比"
        : text.includes("\n")
          ? "短文を改行で積む"
          : /わかる|あるある|だよね|じゃない\?|じゃない？|共感|あるある/.test(text)
            ? "共感を呼びかける"
            : /私が|私も|俺が|俺は|僕が|僕は|自分が|やってみた|してみた|経験|体験した|実際に/.test(text)
              ? "体験を共有する"
              : /大事|大切|コツ|ポイント|注意|危険|やめとけ|学び|気づき|教訓|まとめ/.test(text)
                ? "教訓や注意を伝える"
                : /\d/.test(text)
                  ? "数字で具体化する"
                  : "一つの観察を短く言い切る";
  const reactionReason = text.includes("？") || text.includes("?")
    ? "自分の経験と答えを比べたくなる"
    : text.includes("知ら") || text.includes("意外") || text.includes("実は")
      ? "知らなかった事実への驚き"
      : /わかる|あるある|だよね/.test(text)
        ? "共感してうなずきたくなる"
        : /やってみた|経験|実際に/.test(text)
          ? "体験を疑似体験して比べたくなる"
          : "読者が自分ごと化しやすい具体性";
  return { hook, structure, reaction_reason: reactionReason };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function computePatternAnalysis(
  posts: Array<{
    text: string;
    metrics: PostMetrics;
    pattern?: PostPattern;
  }>,
  accountId: string,
  measurementWindow: "24h" | "48h" | "72h" = "72h",
  exposureMetric: "views" | "impressions" = "impressions",
): PatternAnalysis {
  // Do not let missing/zero exposure enter the denominator or pattern ranking.
  const measuredPosts = posts.filter(
    (post) =>
      post.metrics.impressions !== null &&
      post.metrics.impressions !== undefined &&
      Number.isFinite(post.metrics.impressions) &&
      post.metrics.impressions > 0,
  );
  const groups = new Map<
    string,
    Array<{
      rate: number | null;
      impressions: number;
      likes: number | null;
      replies: number | null;
      reposts: number | null;
    }>
  >();

  for (const post of measuredPosts) {
    const rate = engagementRate(post.metrics);
    const key = extractPattern(post.text).structure;
    const group = groups.get(key) ?? [];
    group.push({
      rate,
      impressions: post.metrics.impressions as number,
      likes: post.metrics.reaction_counters_missing?.includes("likes") ? null : post.metrics.likes ?? 0,
      replies: post.metrics.reaction_counters_missing?.includes("replies") ? null : post.metrics.replies ?? 0,
      reposts: post.metrics.reaction_counters_missing?.includes("reposts_or_rethreads") ? null : post.metrics.reposts_or_rethreads ?? 0,
    });
    groups.set(key, group);
  }

  const impressions = measuredPosts.map(
    (post) => post.metrics.impressions as number,
  );
  // Each caller already supplies one account, character version and fixed-age
  // snapshot window. Never normalize against a different account or post age.
  const accountMedianImpressions = impressions.length > 0 ? median(impressions) : null;
  const patterns: PatternStat[] = Array.from(groups.entries()).map(
    ([structure, group]) => {
      const groupImpressions = group.map((item) => item.impressions);
      const groupMedian = median(groupImpressions);
      const rates = group.map(item=>item.rate).filter((rate):rate is number=>rate!==null);
      const total = (key: "likes"|"replies"|"reposts") => group.some(item=>item[key]===null) ? null : group.reduce((sum,item)=>sum+item[key]!,0);
      const validBaseline = accountMedianImpressions !== null && accountMedianImpressions > 0;
      return {
        structure,
        count: group.length,
        avgEngagementRate:
          rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : null,
        medianEngagementRate: rates.length ? median(rates) : null,
        medianImpressions: groupMedian,
        medianExposureLift: validBaseline ? groupMedian / accountMedianImpressions : null,
        maxExposureLift: validBaseline ? Math.max(...groupImpressions) / accountMedianImpressions : null,
        outliersAtLeast3x: validBaseline
          ? groupImpressions.filter((value) => value >= accountMedianImpressions * 3).length
          : 0,
        totalImpressions: group.reduce((sum, item) => sum + item.impressions, 0),
        totalLikes: total("likes"),
        totalReplies: total("replies"),
        totalReposts: total("reposts"),
      };
    },
  );
  const rates = measuredPosts
    .map((post) => engagementRate(post.metrics))
    .filter((rate): rate is number => rate !== null);

  return {
    account_id: accountId,
    accountMedianEngagementRate: rates.length > 0 ? median(rates) : null,
    accountMedianImpressions,
    measurementWindow,
    exposureMetric,
    patterns: patterns.sort(
      (a, b) =>
        b.medianImpressions - a.medianImpressions ||
        (b.medianEngagementRate ?? -1) - (a.medianEngagementRate ?? -1),
    ),
    analyzedPosts: measuredPosts.length,
    updatedAt: new Date().toISOString(),
  };
}
