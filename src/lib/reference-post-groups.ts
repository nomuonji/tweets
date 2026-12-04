import type { ExemplaryPost, ReferencePostSource } from "./types";

export function sourceFromUrl(value: string): ReferencePostSource {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password || u.port) throw new Error("HTTPS SNS URL required.");
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const platform = ["x.com", "twitter.com"].includes(host) ? "x" : ["threads.com", "threads.net"].includes(host) ? "threads" : null;
  if (!platform || !parts[0]) throw new Error("X or Threads source URL required.");
  if (platform === "threads" && !parts[0].startsWith("@")) throw new Error("Threads source handle required.");
  if (platform === "x" && ["i","home","search","explore","intent","share","settings","messages","notifications"].includes(parts[0].toLowerCase())) throw new Error("X source handle required.");
  const handle = parts[0].replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_.]{1,30}$/.test(handle) || (platform === "x" && !/^[a-z0-9_]{1,15}$/.test(handle))) throw new Error("Invalid source handle.");
  return { platform, handle, url: u.origin + u.pathname };
}

export function normalizeReferenceSource(value: unknown): ReferencePostSource | null {
  if (value === null) return null;
  if (typeof value !== "object" || !value) throw new Error("Invalid reference source.");
  const input = value as Record<string, unknown>;
  if (input.platform !== "x" && input.platform !== "threads") throw new Error("Invalid source platform.");
  const handle = typeof input.handle === "string" ? input.handle.trim().replace(/^@/, "").toLowerCase() : "";
  if (!/^[a-z0-9_.]{1,30}$/.test(handle) || (input.platform === "x" && !/^[a-z0-9_]{1,15}$/.test(handle))) throw new Error("Invalid source handle.");
  if (input.url != null && typeof input.url !== "string") throw new Error("Invalid source URL.");
  if (typeof input.url === "string" && input.url.trim()) {
    const parsed = sourceFromUrl(input.url.trim());
    if (parsed.platform !== input.platform || parsed.handle !== handle) throw new Error("Source URL and account do not match.");
    return parsed;
  }
  return { platform: input.platform, handle };
}

export function getReferenceSource(post: Pick<ExemplaryPost, "source">): ReferencePostSource | null {
  try { return normalizeReferenceSource(post.source ?? null); } catch { return null; }
}

export function groupReferencePosts<T extends Pick<ExemplaryPost, "source">>(posts: readonly T[]) {
  const groups = new Map<string, { key: string; source: ReferencePostSource | null; posts: T[] }>();
  for (const post of posts) {
    const source = getReferenceSource(post);
    const key = source ? source.platform + ":" + source.handle : "unknown";
    if (!groups.has(key)) groups.set(key, { key, source: source ? { platform: source.platform, handle: source.handle } : null, posts: [] });
    groups.get(key)!.posts.push(post);
  }
  return Array.from(groups.values()).sort((a,b) => Number(a.key === "unknown") - Number(b.key === "unknown"));
}

/** Round-robin keeps a prolific source from crowding out other source accounts. */
export function sampleReferencePosts<T extends Pick<ExemplaryPost, "source">>(posts: readonly T[], limit: number): T[] {
  const groups = groupReferencePosts(posts);
  const out: T[] = [];
  for (let i=0; out.length < limit; i++) {
    let added = false;
    for (const group of groups) {
      if (i >= group.posts.length) continue;
      out.push(group.posts[i]); added = true;
      if (out.length >= limit) break;
    }
    if (!added) break;
  }
  return out;
}
