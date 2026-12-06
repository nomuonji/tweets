// Keep routing eligibility independent from diagnostics. An empty allowlist
// is unrestricted; two explicit lists with no intersection can never route.
type RouteSource = {
  id: string;
  status: string;
  allowed_account_ids?: string[];
  allowed_platforms?: string[];
};
type RouteItem = {
  id: string;
  source_id: string;
  status: string;
  allowed_account_ids?: string[];
};
export function selectOwnedContentRoutes<T extends RouteItem>(
  account: { id: string; platform: string },
  sources: RouteSource[],
  items: T[],
  limit: number,
) {
  const sourceMap = new Map(sources.filter(source =>
    source.status === "active" &&
    (!source.allowed_account_ids?.length || source.allowed_account_ids.includes(account.id))
  ).map(source => [source.id, source]));
  const candidates: T[] = [];
  const conflicts: Array<{sourceId: string; itemId: string; reason: "disjoint_explicit_allowlists"}> = [];
  for (const item of items) {
    const source = sourceMap.get(item.source_id);
    if (!source || item.status !== "active") continue;
    const allowed = item.allowed_account_ids ?? [];
    const parentAllowed = source.allowed_account_ids ?? [];
    if (parentAllowed.length && allowed.length &&
        !allowed.some(id => parentAllowed.includes(id)) &&
        (!source.allowed_platforms?.length || source.allowed_platforms.includes(account.platform))) {
      conflicts.push({sourceId: source.id, itemId: item.id, reason: "disjoint_explicit_allowlists"});
    }
    if (!allowed.length || allowed.includes(account.id)) candidates.push(item);
  }
  return {
    // The existing score/policy still owns eligibility and ranking.
    candidateItems: candidates.slice(0, limit),
    routingDiagnostics: {
      explicitAllowlistConflictCount: conflicts.length,
      conflicts: conflicts.slice(0, 20),
      conflictsTruncated: conflicts.length > 20,
      action: conflicts.length ? "Review canonical source and item permissions; never broaden them automatically." : null,
    },
  };
}
