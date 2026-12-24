/**
 * Durable shared storage for abuse-control buckets (guest / user / per-IP /
 * metadata backstop).
 *
 * The math itself is pure (`quota-math.ts`). This module only moves a bucket
 * between the database and that math inside a row-locked transaction, so the
 * token budgets are real across serverless instances and cold starts instead
 * of per-process Maps. The same Postgres abstraction the proxy repository uses
 * is reused here — one shared second handle per process — which also gives the
 * bucket store the preview (PGLite) implementation for free.
 *
 * The bucket key is the quota identity built by `guest-limit.server.ts`.
 * Spends hold timestamps, costs, and opaque IDs for exact refunds.
 */
import { randomUUID } from "node:crypto";
import type { ProxyDatabase } from "./user-proxy-repository-db.server.ts";
import { applyRefund, applyTake, type Bucket, type QuotaPlan, type TakeResult } from "./quota-math.ts";

export { type Bucket, type QuotaPlan, type TakeResult } from "./quota-math.ts";

type SharedTakeResult = Extract<TakeResult, { ok: false }>
  | (Extract<TakeResult, { ok: true }> & { spendId: string });

/** How far past any plan window a row may sit before the sweeper reclaims it. */
const SWEEP_AFTER_MS = 60 * 60_000;
/** Per-process throttle so hot routes do not run a DELETE on every charge. */
const SWEEP_EVERY_MS = 120_000;
let lastSweepAt = 0;

/** Read both legacy and ID-bearing spends, dropping malformed entries. */
function parseSpends(raw: unknown): Bucket["spends"] {
  if (!Array.isArray(raw)) return [];
  const out: Bucket["spends"] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const at = (item as { at?: unknown }).at;
    const cost = (item as { cost?: unknown }).cost;
    if (typeof at !== "number" || !Number.isFinite(at)) continue;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) continue;
    const id = (item as { id?: unknown }).id;
    out.push(typeof id === "string" ? { at, cost, id } : { at, cost });
  }
  return out;
}

/** Reclaim rows idle long enough that recreation is identical (no live debt). */
export async function sweepQuotaRows(database?: ProxyDatabase): Promise<void> {
  const store = await getStore(database);
  await store.transaction(async (transaction) => {
    await transaction.query("delete from velo_quota_state where updated_at < now() - make_interval(secs => $1)", [
      SWEEP_AFTER_MS / 1000,
    ]);
  });
}

/** One shared second DB handle per process (see user-proxy-repository-db). */
async function getStore(database?: ProxyDatabase): Promise<ProxyDatabase> {
  if (database) return database;
  const { getProxyDatabase } = await import("./user-proxy-repository-db.server.ts");
  return getProxyDatabase();
}

/** Opportunistic, failure-tolerant sweep — a skipped sweep only delays cleanup. */
async function maybeSweep(store: ProxyDatabase, now: number): Promise<void> {
  if (lastSweepAt === 0) {
    // First touch in the process warms the gate without making the first
    // request pay for the reclaim.
    lastSweepAt = now;
    return;
  }
  if (now - lastSweepAt < SWEEP_EVERY_MS) return;
  lastSweepAt = now;
  try {
    await sweepQuotaRows(store);
  } catch {
    /* a failed sweep only means stale rows live a little longer */
  }
}

/**
 * Initialize the row with conflict handling BEFORE locking it. `select … for
 * update` cannot lock a missing row, so two connections that both observe a
 * cold key otherwise race their inserts and the loser dies with 23505 — an
 * HTTP 500 for a request that had full capacity available (Devin PR-review
 * P2). `insert … on conflict (key)` is itself atomic, so exactly one caller
 * creates the row and every loser's no-op update resolves the clash; the
 * subsequent FOR UPDATE then always sees a lockable row. On conflict we point
 * `updated_at` at its existing value so the refill math keeps the row's real
 * last-touched time.
 */
const INITIALIZE_ROW = "insert into velo_quota_state (key, plan, tokens, updated_at, spends) values ($1, $2, $3, $4, $5::jsonb) on conflict (key) do update set updated_at = velo_quota_state.updated_at";

export async function takeTokensShared(
  key: string,
  plan: QuotaPlan,
  cost: number,
  now = Date.now(),
  database?: ProxyDatabase,
): Promise<SharedTakeResult> {
  const store = await getStore(database);
  await maybeSweep(store, now);
  const spendId = randomUUID();
  return store.transaction(async (transaction) => {
    await transaction.query(INITIALIZE_ROW, [
      key,
      plan.name,
      plan.capacity,
      new Date(now),
      JSON.stringify([] as Bucket["spends"]),
    ]);
    const existing = await transaction.query<{ tokens: number; updated_at: Date; spends: unknown }>(
      "select tokens, updated_at, spends from velo_quota_state where key = $1 for update",
      [key],
    );
    const row = existing.rows[0];
    // The upsert guarantees the row; an interleaved sweep (it only sheds rows
    // idle beyond any plan window) is the sole way none exists — fall back to
    // a fresh bucket and re-initialize.
    const bucket: Bucket = row
      ? {
          tokens: Number(row.tokens),
          updatedAt: new Date(row.updated_at).getTime(),
          spends: parseSpends(row.spends),
        }
      : { tokens: plan.capacity, updatedAt: now, spends: [] };
    const outcome = applyTake(bucket, plan, cost, now, spendId);
    if (row) {
      await transaction.query(
        "update velo_quota_state set tokens = $2, updated_at = $3, spends = $4::jsonb where key = $1",
        [key, bucket.tokens, new Date(bucket.updatedAt), JSON.stringify(bucket.spends)],
      );
    } else {
      await transaction.query(INITIALIZE_ROW, [
        key,
        plan.name,
        bucket.tokens,
        new Date(bucket.updatedAt),
        JSON.stringify(bucket.spends),
      ]);
    }
    return outcome.ok ? { ...outcome, spendId } : outcome;
  });
}

/**
 * Return tokens to the shared bucket for `key` (used for refunds of charged
 * requests that failed before serving bytes). Best-effort, as before.
 */
export async function refundTokensShared(
  key: string,
  plan: QuotaPlan,
  spendId: string,
  now = Date.now(),
  database?: ProxyDatabase,
): Promise<void> {
  const store = await getStore(database);
  await store.transaction(async (transaction) => {
    const existing = await transaction.query<{ tokens: number; updated_at: Date; spends: unknown }>(
      "select tokens, updated_at, spends from velo_quota_state where key = $1 for update",
      [key],
    );
    const row = existing.rows[0];
    if (!row) return; // bucket fully reclained — recreation makes a refund moot
    const bucket: Bucket = {
      tokens: Number(row.tokens),
      updatedAt: new Date(row.updated_at).getTime(),
      spends: parseSpends(row.spends),
    };
    applyRefund(bucket, plan, spendId, now);
    await transaction.query(
      "update velo_quota_state set tokens = $2, updated_at = $3, spends = $4::jsonb where key = $1",
      [key, bucket.tokens, new Date(bucket.updatedAt), JSON.stringify(bucket.spends)],
    );
  });
}
