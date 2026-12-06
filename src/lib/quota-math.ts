/**
 * Pure token-bucket + sliding-window math shared by the in-process tests, the
 * server functions, and the durable store (quota-store.server.ts).
 *
 * No node, env, or request imports — the same numbers must govern every
 * backend, so the semantics live here and only persistence differs.
 */

// Rows written before spend IDs were added still count until they expire.
export type Spend = { at: number; cost: number; id?: string };

/** A plan as persisted/configured. `refillPerMs` refills to `capacity` in
 * (capacity/refillPerMs) ms; `windowMax` bounds the sliding-window load. */
export type QuotaPlan = {
  name: string;
  capacity: number;
  refillPerMs: number;
  windowMax: number;
  windowMs: number;
};

export type Bucket = {
  tokens: number;
  updatedAt: number;
  spends: Spend[];
};

export type TakeResult = {
  remaining: number;
  retryAfterSec: number;
  limit: number;
} & ({ ok: true; reason: "ok" } | { ok: false; reason: "burst" | "window" });

export function pruneSpends(spends: Spend[], now: number, windowMs: number): Spend[] {
  const cutoff = now - windowMs;
  return spends.filter((spend) => spend.at > cutoff);
}

export function windowLoad(spends: Spend[]): number {
  return spends.reduce((sum, spend) => spend.cost + sum, 0);
}

export function slidingRetryAfterSec(
  spends: Spend[],
  cost: number,
  windowMax: number,
  windowMs: number,
  now: number,
): number {
  const live = [...pruneSpends(spends, now, windowMs)].sort((a, b) => a.at - b.at);
  let load = windowLoad(live);
  if (load + cost <= windowMax) return 1;
  let waitUntil = now + windowMs;
  for (const spend of live) {
    load -= spend.cost;
    waitUntil = spend.at + windowMs;
    if (load + cost <= windowMax) break;
  }
  return Math.max(1, Math.ceil((waitUntil - now) / 1000));
}

/** Seconds until one more burst token exists — what a caller at zero must wait. */
export function retryAfterOneToken(plan: QuotaPlan): number {
  return Math.max(1, Math.ceil(1 / Math.max(plan.refillPerMs, 1e-9) / 1000));
}

/**
 * Refill toward capacity from `updatedAt` to `now`. A backwards clock step
 * (NTP, VM resume) must not move the marker backwards — otherwise the next
 * refill would compute a huge elapsed and hand back the whole bucket.
 */
export function refill(bucket: Bucket, plan: QuotaPlan, now: number): void {
  const elapsed = Math.max(0, now - bucket.updatedAt);
  bucket.tokens = Math.min(plan.capacity, bucket.tokens + elapsed * plan.refillPerMs);
  if (now > bucket.updatedAt) bucket.updatedAt = now;
}

/**
 * Spend `cost` from `bucket` (mutated in place, as before) under `plan`.
 *
 * The window is checked BEFORE the burst budget so the reported constraint is
 * the one that actually binds — advertising sliding-window room while the
 * burst bucket is empty would tell a well-behaved caller it has budget and
 * then 429 it on the very next request.
 */
export function applyTake(bucket: Bucket, plan: QuotaPlan, cost: number, now: number, id?: string): TakeResult {
  refill(bucket, plan, now);
  bucket.spends = pruneSpends(bucket.spends, now, plan.windowMs);
  const load = windowLoad(bucket.spends);
  const deficit = Math.max(0, cost - bucket.tokens);
  const retryBurst = Math.max(1, Math.ceil(deficit / Math.max(plan.refillPerMs, 1e-9) / 1000));
  if (load + cost > plan.windowMax) {
    return {
      ok: false,
      remaining: 0,
      retryAfterSec: slidingRetryAfterSec(bucket.spends, cost, plan.windowMax, plan.windowMs, now),
      limit: plan.windowMax,
      reason: "window",
    };
  }
  if (bucket.tokens < cost) {
    return {
      ok: false,
      remaining: Math.floor(bucket.tokens),
      retryAfterSec: retryBurst,
      limit: plan.windowMax,
      reason: "burst",
    };
  }
  bucket.tokens -= cost;
  bucket.spends.push(id === undefined ? { at: now, cost } : { at: now, cost, id });
  return {
    ok: true,
    remaining: Math.max(0, Math.min(plan.windowMax - (load + cost), Math.floor(bucket.tokens))),
    retryAfterSec: bucket.tokens < 1 ? retryAfterOneToken(plan) : 1,
    limit: plan.windowMax,
    reason: "ok",
  };
}

/** Credit a live charge once, even when equal-cost requests finish out of order. */
export function applyRefund(bucket: Bucket, plan: QuotaPlan, id: string, now: number): void {
  refill(bucket, plan, now);
  bucket.spends = pruneSpends(bucket.spends, now, plan.windowMs);
  const index = bucket.spends.findIndex((spend) => spend.id === id);
  if (index < 0) return;
  const [spend] = bucket.spends.splice(index, 1);
  bucket.tokens = Math.min(plan.capacity, bucket.tokens + spend!.cost);
}
