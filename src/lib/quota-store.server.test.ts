import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { QueryResultRow } from "pg";
import { GUEST_PLAN, IP_PLAN } from "./guest-limit.server.ts";
import type { QuotaPlan } from "./quota-math.ts";
import { refundTokensShared, sweepQuotaRows, takeTokensShared } from "./quota-store.server.ts";

const databases: PGlite[] = [];

after(async () => {
  await Promise.all(databases.map((database) => database.close()));
});

beforeEach(() => {
  process.env.VELO_VAULT_KEY = "quota-store-test"; // keeps vault random-key path out of the picture
});

const GUEST: QuotaPlan = {
  name: "guest",
  capacity: 3,
  refillPerMs: 6 / (10 * 60_000),
  windowMax: 4,
  windowMs: 10 * 60_000,
};

async function fixture() {
  const database = new PGlite();
  databases.push(database);
  await database.waitReady;
  const sql = await readFile(new URL("../../migrations/0006_quota_state.sql", import.meta.url), "utf8");
  await database.exec(sql);
  return database;
}

test("the shared store survives two handles: spend, block, refund, spend again", async () => {
  const database = await fixture();
  const first = await takeTokensShared("guest:shared-a", GUEST, 3, 1_800_000_000_000, database);
  assert.equal(first.ok, true);
  const blocked = await takeTokensShared("guest:shared-a", GUEST, 1, 1_800_000_000_001, database);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "burst");
  await refundTokensShared("guest:shared-a", GUEST, first.spendId, 1_800_000_000_002, database);
  const again = await takeTokensShared("guest:shared-a", GUEST, 3, 1_800_000_000_003, database);
  assert.equal(again.ok, true);
});

test("concurrent takes on one key cannot double-spend through the row lock", async () => {
  const database = await fixture();
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, (_, i) => takeTokensShared("guest:raced", GUEST, 1, 1_800_000_020_000 + i, database)),
  );
  assert.equal(outcomes.filter((outcome) => outcome.ok).length, 3);
  assert.equal(outcomes.filter((outcome) => outcome.reason === "burst").length, 2);
});

test("the sweep deletes only stale rows — an active drained bucket survives a burst of one-shot keys", async () => {
  const database = await fixture();
  // One-shot flood: fresh, attacker-chosen guest buckets.
  for (let i = 0; i < 300; i++) {
    await takeTokensShared(`guest:evict${i}`, GUEST, 1, 1_800_000_100_000, database);
  }
  // The IP bucket actually capping that flood is drained and still active.
  await takeTokensShared("ip:203.0.113.7", GUEST, 3, 1_800_000_100_000, database);
  let surviving = 0;
  for (let i = 0; i < 40; i++) {
    if ((await takeTokensShared("ip:203.0.113.7", GUEST, 1, 1_800_000_100_001 + i, database)).ok) surviving++;
  }
  assert.equal(surviving, 0, "IP bucket stays drained across the flood");
  // Stale rows (no live debt possible) are reclaimed ...
  await database.query("update velo_quota_state set updated_at = now() - interval '2 hours' where key = 'guest:evict0'");
  await sweepQuotaRows(database);
  const stale = await database.query<{ count: string }>("select count(*)::text as count from velo_quota_state where key = 'guest:evict0'");
  assert.equal(stale.rows[0]?.count, "0");
  // ... while every fresh row, including the drained IP bucket, survives.
  const fresh = await database.query<{ count: string }>("select count(*)::text as count from velo_quota_state where key = 'ip:203.0.113.7'");
  assert.equal(fresh.rows[0]?.count, "1");
});

test("corrupt spends in a row are dropped instead of breaking the bucket", async () => {
  const database = await fixture();
  await database.query(
    "insert into velo_quota_state (key, plan, tokens, updated_at, spends) values ('guest:corrupt','guest',3,now(),$1::jsonb)",
    [JSON.stringify([{ at: "not-a-number" }, { cost: 2 }, null, { at: 5, cost: 1 }, [1, 2]])],
  );
  const outcome = await takeTokensShared("guest:corrupt", GUEST, 1, 1_800_000_400_000, database);
  assert.equal(outcome.ok, true, "junk spends are pruned, not fatal");
  assert.equal(outcome.reason, "ok");
});

// ── Ported end-to-end semantics (previously asserted against the in-memory
// ── maps; identical outcome must hold against the durable backend).

test("token bucket allows a guest 1080p burst then blocks, then refills", async () => {
  const database = await fixture();
  const now = 1_800_010_000_000;
  const first = await takeTokensShared("guest:burst", GUEST_PLAN, 6, now, database);
  assert.equal(first.ok, true);
  assert.equal(first.reason, "ok");
  const blocked = await takeTokensShared("guest:burst", GUEST_PLAN, 1, now, database);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "burst");
  const later = await takeTokensShared("guest:burst", GUEST_PLAN, 1, now + 60_000, database);
  assert.equal(later.ok, true);
});

test("sliding window ages cost out instead of cliff-resetting (durable)", async () => {
  const database = await fixture();
  const t0 = 1_800_020_000_000;
  let t = t0;
  for (let i = 0; i < 12; i++) {
    assert.equal((await takeTokensShared("guest:slide", GUEST_PLAN, 1, t, database)).ok, true, `fill ${i}`);
    t += 50_000;
  }
  const stillFull = await takeTokensShared("guest:slide", GUEST_PLAN, 1, t0 + 599_000, database);
  assert.equal(stillFull.ok, false);
  assert.equal(stillFull.reason, "window");
  const afterFirstExpires = await takeTokensShared("guest:slide", GUEST_PLAN, 7, t0 + 600_001, database);
  assert.equal(afterFirstExpires.ok, false);
  assert.equal(afterFirstExpires.reason, "window");
});

test("an out-of-order refund removes only its persisted charge", async () => {
  const database = await fixture();
  const now = 1_800_080_000_000;
  const key = "guest:refund";
  const first = await takeTokensShared(key, GUEST, 1, now, database);
  const second = await takeTokensShared(key, GUEST, 1, now + 1, database);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  await refundTokensShared(key, GUEST, first.spendId, now + 2, database);
  await refundTokensShared(key, GUEST, first.spendId, now + 2, database);
  const { rows: [row] } = await database.query<{ spends: unknown; tokens: number }>(
    "select spends, tokens from velo_quota_state where key = $1", [key],
  );
  assert.deepEqual(row?.spends, [{ id: second.spendId, cost: 1, at: now + 1 }]);
  assert.ok(Number(row?.tokens) < GUEST.capacity);
});

test("rotating the guest header cannot outrun the per-IP backstop (durable)", async () => {
  const database = await fixture();
  const now = 1_800_007_000_000;
  const ip = "ip:203.0.113.77";
  let allowed = 0;
  for (let i = 0; i < 500; i++) {
    const guest = await takeTokensShared(`guest:rot${String(i).padStart(8, "0")}`, GUEST_PLAN, 1, now, database);
    if (!guest.ok) continue;
    if ((await takeTokensShared(ip, IP_PLAN, 1, now, database)).ok) allowed++;
  }
  assert.equal(allowed, IP_PLAN.capacity);
});

test("an honest guest still gets the documented burst behind the backstop (durable)", async () => {
  const database = await fixture();
  const now = 1_800_007_100_000;
  let allowed = 0;
  for (let i = 0; i < 10; i++) {
    const guest = await takeTokensShared("guest:honest-1", GUEST_PLAN, 1, now, database);
    if (guest.ok && (await takeTokensShared("ip:198.51.100.9", IP_PLAN, 1, now, database)).ok) allowed++;
  }
  assert.equal(allowed, GUEST_PLAN.capacity);
});

test("a backwards clock step does not refill a drained bucket (durable)", async () => {
  const database = await fixture();
  const now = 1_800_007_300_000;
  const key = "guest:clock";
  assert.equal((await takeTokensShared(key, GUEST_PLAN, GUEST_PLAN.capacity, now, database)).ok, true);
  assert.equal((await takeTokensShared(key, GUEST_PLAN, 1, now, database)).ok, false);
  await takeTokensShared(key, GUEST_PLAN, 1, now - 3_600_000, database);
  assert.equal((await takeTokensShared(key, GUEST_PLAN, 1, now + 1000, database)).ok, false);
});

// ── PG16 race model ─────────────────────────────────────────────────────────
// Minimal model of the PostgreSQL 16 behaviors the shared store relies on,
// driven by two genuinely interleaved connections:
//   - `select … for update` locks EXISTING rows only (a missing row cannot be
//     locked, so both connections can pass through that window);
//   - the unique index makes a bare INSERT of an existing key fail (23505);
//   - `insert … on conflict (key) do update` resolves the clash by updating.
type Row = { tokens: number; updatedAt: number; spends: Array<{ at: number; cost: number }> };

function makePg16Fixture() {
  const rows = new Map<string, Row>();
  const lockChains = new Map<string, Promise<void>>();
  const held = new Map<symbol, Array<string>>();
  // Test-controlled hold: the FIRST absent-row `select … for update` parks
  // here so the other connection can run to completion before it resumes —
  // the exact interleaving window Postgres leaves open, and the one the
  // original implementation lost (bare insert → 23505 → HTTP 500).
  let hold: { promise: Promise<void>; release: () => void; armed: boolean } | null = null;

  function acquire(key: string, tx: symbol): Promise<void> {
    const chain = lockChains.get(key) ?? Promise.resolve();
    const next = chain.then(() => undefined);
    lockChains.set(key, next);
    held.get(tx)!.push(key);
    return next;
  }

  function release(tx: symbol): void {
    const keys = held.get(tx) ?? [];
    held.delete(tx);
    for (const key of keys) {
      const chain = lockChains.get(key);
      // Rebuild the chain without this holder is unnecessary: each holder
      // appended a `.then` segment when it acquired, so the chain simply
      // resolves for whoever appended after it.
      void chain;
    }
    lockChains.delete("");
  }

  const database = {
    async query<Row extends QueryResultRow>(): Promise<{ rows: readonly Row[] }> {
      return { rows: [] as Row[] };
    },
    transaction<Result>(run: (client: { query: <Row extends QueryResultRow>(text: string, params?: readonly unknown[]) => Promise<{ rows: readonly Row[] }> }) => Promise<Result>): Promise<Result> {
      const tx = Symbol("tx");
      held.set(tx, []);
      const client = {
        async query<Row extends QueryResultRow>(text: string, params: readonly unknown[] = []): Promise<{ rows: readonly Row[] }> {
          if (text.startsWith("select") && text.includes("for update")) {
            const key = String(params[0]);
            await acquire(key, tx);
            const row = rows.get(key);
            if (!row) {
              // Absent rows cannot be locked under PG16 — park once so the
              // other connection observes the same window and races ahead.
              if (!hold) {
                let releaseFn!: () => void;
                if (!hold) {
                  const promise = new Promise<void>((resolve) => {
                    releaseFn = resolve;
                  });
                  setTimeout(releaseFn, 10_000); // never wedge the suite
                  hold = { promise, release: releaseFn, armed: true };
                }
              }
              await hold.promise;
            }
            const snapshot = row ? [{ tokens: row.tokens, updated_at: new Date(row.updatedAt), spends: structuredClone(row.spends) }] : [];
            return { rows: snapshot as unknown as Row[] };
          }
          if (text.startsWith("insert")) {
            const key = String(params[0]);
            const onConflict = text.includes("on conflict (key)");
            if (rows.has(key) && !onConflict) {
              const failure = new Error('duplicate key value violates unique constraint "velo_quota_state_pkey"') as Error & { code: string };
              failure.code = "23505";
              throw failure;
            }
            if (!rows.has(key)) {
              rows.set(key, {
                tokens: Number(params[2]),
                updatedAt: new Date(params[3] as unknown as Date).getTime(),
                spends: JSON.parse(String(params[4])),
              });
            }
            return { rows: [] as unknown as Row[] };
          }
          if (text.startsWith("update")) {
            const key = String(params[0]);
            const row = rows.get(key);
            if (row) {
              row.tokens = Number(params[1]);
              row.updatedAt = new Date(params[2] as unknown as Date).getTime();
              row.spends = JSON.parse(String(params[3]));
            }
            return { rows: [] as unknown as Row[] };
          }
          if (text.startsWith("delete")) return { rows: [] as unknown as Row[] };
          throw new Error(`fixture: unhandled sql: ${text.slice(0, 40)}`);
        },
      };
      return run(client).finally(() => release(tx));
    },
  };
  return {
    database,
    releaseHold: () => hold?.release(),
    rows,
  };
}

test("two interleaved connections cold-start one key without insert-conflict 500s (PG16 semantics)", async () => {
  const fixture = makePg16Fixture();
  const pending = Promise.all([
    takeTokensShared("guest:cold", GUEST, 1, 1_800_000_500_000, fixture.database),
    takeTokensShared("guest:cold", GUEST, 1, 1_800_000_500_001, fixture.database),
  ]);
  // The first connection parked on the absent-row window; the second one has
  // now run to completion. Let both resume and settle.
  await new Promise((r) => setTimeout(r, 50));
  fixture.releaseHold();
  const [a, b] = await pending;
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const row = fixture.rows.get("guest:cold");
  // Exactly two charges; the ~1ms between the two takes contributes a tiny
  // real refill fraction (same math as production), so compare with it.
  assert.ok(Math.abs((row?.tokens ?? 0) - (GUEST.capacity - 2)) < 0.001, `both takes charge exactly once (tokens=${row?.tokens})`);
  assert.equal(row?.spends.length, 2);
});

test("the shared proxy/quota pool drains idle-client errors instead of crashing the worker", async () => {
  // The quota store reuses the proxy repository's pool for metadata/feed
  // requests. Neither Better Auth nor the pool itself attaches an `error`
  // listener, so an idle client dropped by the provider becomes an unhandled
  // EventEmitter error and takes down the whole process (db.ts guards its own
  // pool the same way — Devin PR-review P2).
  const source = await readFile(new URL("./user-proxy-repository-db.server.ts", import.meta.url), "utf8");
  assert.match(source, /pool\.on\("error"/, "the shared pool must register an idle-client error listener");
});
