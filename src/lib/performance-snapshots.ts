import type { PostMetrics, PostPerformanceSnapshot } from "@/lib/types";

export type PerformanceWindow = "24h" | "72h";
export type PerformanceSnapshotUpdate = Partial<
  Record<PerformanceWindow, PostPerformanceSnapshot>
>;

/**
 * The scheduled sync runs every six hours. Capture one observation in the
 * first sync window after each target age, rather than comparing lifetime
 * totals from posts with different amounts of exposure time.
 *
 * A missed window is intentionally left missing; we do not backfill a later
 * cumulative value and mislabel it as a 24h/72h observation.
 */
const WINDOWS: Record<PerformanceWindow, { start: number; end: number }> = {
  "24h": { start: 24, end: 30 },
  "72h": { start: 72, end: 78 },
};

// Legacy imports can retain ISO timestamps with numeric timezone offsets,
// while native D1 receipts use UTC. A lexical date query is only a candidate
// selection, never the age test. Cover RFC 3339 offsets (±14h) plus a second
// for equivalent strings with different fractional-second precision.
export function performanceSnapshotCandidateBounds(now: Date, window: PerformanceWindow) {
  const { start, end } = WINDOWS[window];
  const pad = 14 * 60 * 60 * 1000 + 1000;
  const hour = 60 * 60 * 1000;
  const ms = now.getTime();
  if (!Number.isFinite(ms)) throw Error("Invalid snapshot query time");
  return {
    from: new Date(ms - end * hour - pad).toISOString(),
    until: new Date(ms - start * hour + pad).toISOString(),
  };
}

export function isPerformanceSnapshotDue(createdAt: string, now: Date, window: PerformanceWindow): boolean {
  const age = (now.getTime() - Date.parse(createdAt)) / (60 * 60 * 1000);
  return Number.isFinite(age) && age >= WINDOWS[window].start && age < WINDOWS[window].end;
}

/** Fixed-age evidence must have a real observation time inside the capture window. */
export function hasValidPerformanceSnapshotTime(
  createdAt: string,
  snapshot: PostPerformanceSnapshot | undefined,
  window: PerformanceWindow,
): snapshot is PostPerformanceSnapshot {
  return Boolean(snapshot && isPerformanceSnapshotDue(createdAt, new Date(snapshot.captured_at), window));
}

/** A checkpoint only blocks another capture when both its actual time and
 * measured exposure are valid. A measured zero is not missing. */
export function hasUsablePerformanceSnapshot(
  createdAt: string,
  snapshot: PostPerformanceSnapshot | undefined,
  window: PerformanceWindow,
): snapshot is PostPerformanceSnapshot {
  return hasValidPerformanceSnapshotTime(createdAt, snapshot, window) &&
    typeof snapshot.metrics?.impressions === "number" &&
    Number.isFinite(snapshot.metrics.impressions) &&
    snapshot.metrics.impressions >= 0;
}

/** Keep the first usable checkpoint. Never merge fields from an invalid
 * historical snapshot into a replacement observation. */
export function selectPerformanceSnapshotWrites(
  createdAt: string,
  existing: PerformanceSnapshotUpdate | undefined,
  incoming: PerformanceSnapshotUpdate | undefined,
): Record<string, PostPerformanceSnapshot> {
  const fields: Record<string, PostPerformanceSnapshot> = {};
  for (const window of ["24h","72h"] as const) {
    const candidate = incoming?.[window];
    if (hasUsablePerformanceSnapshot(createdAt,candidate,window) &&
        !hasUsablePerformanceSnapshot(createdAt,existing?.[window],window)) {
      fields["performance_snapshots."+window] = candidate;
    }
  }
  return fields;
}

export function buildPerformanceSnapshotUpdate(
  createdAt: string,
  metrics: PostMetrics,
  exposureMetric: "views" | "impressions",
  now: Date = new Date(),
): PerformanceSnapshotUpdate {
  const createdAtMs = Date.parse(createdAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(nowMs)) return {};

  const ageHours = (nowMs - createdAtMs) / (60 * 60 * 1000);
  if (ageHours < 0) return {};

  const update: PerformanceSnapshotUpdate = {};
  for (const window of Object.keys(WINDOWS) as PerformanceWindow[]) {
    if (!isPerformanceSnapshotDue(createdAt, now, window)) continue;
    update[window] = {
      captured_at: now.toISOString(),
      age_hours: Number(ageHours.toFixed(2)),
      exposure_metric: exposureMetric,
      metrics: {
        impressions: metrics.impressions ?? null,
        ...(metrics.reaction_counters_missing !== undefined ? {reaction_counters_missing: metrics.reaction_counters_missing} : {}),
        likes: metrics.likes ?? 0,
        replies: metrics.replies ?? 0,
        reposts_or_rethreads: metrics.reposts_or_rethreads ?? 0,
        quotes: metrics.quotes ?? 0,
        link_clicks: metrics.link_clicks ?? null,
      },
    };
  }
  return update;
}
