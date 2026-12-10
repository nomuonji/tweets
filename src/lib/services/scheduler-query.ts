/** Minimal query interface shared by Firestore and the in-memory regression fixture. */
export interface PageQuery<T> {
  limit(count: number): PageQuery<T>;
  startAfter(cursor: T): PageQuery<T>;
  get(): Promise<{ readonly docs: readonly T[] }>;
}

/** Exhaust ordered pages or return the first match. Never translate errors into
 * an empty result. Pass document snapshots as cursors so equal timestamps do
 * not skip records. The caller must supply a stable Firestore ordering. */
export async function firstMatchingDocument<T>(
  query: PageQuery<T>,
  matches: (doc: T) => boolean,
  pageSize = 20,
): Promise<T | null> {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) {
    throw new RangeError("pageSize must be a positive integer");
  }
  let cursor: T | undefined;
  for (;;) {
    const page = (await (cursor === undefined ? query : query.startAfter(cursor))
      .limit(pageSize).get()).docs;
    for (const doc of page) {
      if (matches(doc)) return doc;
    }
    if (page.length < pageSize) return null;
    cursor = page[page.length - 1];
  }
}

/** Firestore Admin SDK gRPC RESOURCE_EXHAUSTED (or named SDK equivalent). */
export function isFirestoreResourceExhausted(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === 8 || error.code === "resource-exhausted" ||
    error.code === "RESOURCE_EXHAUSTED" || error.code === "firestore/resource-exhausted";
}
