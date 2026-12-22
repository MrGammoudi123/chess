/**
 * Small in-process rate limiter. Enough to keep one browser from hammering the
 * move endpoint; it is deliberately not a distributed solution.
 */

interface Bucket {
  hits: number[];
}

const store = globalThis as typeof globalThis & { __chessRateBuckets?: Map<string, Bucket> };
const buckets: Map<string, Bucket> = (store.__chessRateBuckets ??= new Map());

/** Sliding window: at most `limit` events per `windowMs` for the given key. */
export function allow(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = buckets.get(key) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((t) => now - t < windowMs);
  if (bucket.hits.length >= limit) {
    buckets.set(key, bucket);
    return false;
  }
  bucket.hits.push(now);
  buckets.set(key, bucket);
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (!v.hits.some((t) => now - t < windowMs)) buckets.delete(k);
    }
  }
  return true;
}
