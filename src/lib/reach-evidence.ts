export const MIN_REACH_PATTERN_SAMPLE = 5;

type ReachStat = { structure: string; count: number; medianImpressions?: number | null };

/** Same-cohort descriptive comparison; never make sparse or tied groups winners/losers. */
export function reachEvidence<T extends ReachStat>(patterns: T[]) {
  const measured = patterns.filter(p => Number.isInteger(p.count) && p.count > 0 &&
    typeof p.medianImpressions === "number" && Number.isFinite(p.medianImpressions) && p.medianImpressions > 0);
  const supported = measured.filter(p => p.count >= MIN_REACH_PATTERN_SAMPLE)
    .sort((a,b) => b.medianImpressions! - a.medianImpressions!);
  const exploratory = measured.filter(p => p.count < MIN_REACH_PATTERN_SAMPLE);
  if (supported.length < 2 || supported[0].medianImpressions === supported[supported.length-1].medianImpressions) {
    return { supported, exploratory, preferred: [] as T[], deprioritized: [] as T[] };
  }
  const highest = supported[0].medianImpressions!;
  const lowest = supported[supported.length-1].medianImpressions!;
  return {
    supported, exploratory,
    preferred: supported.filter(p => p.medianImpressions === highest),
    deprioritized: supported.filter(p => p.medianImpressions === lowest),
  };
}
