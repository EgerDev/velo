import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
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
  await refundTokensShared("guest:shared-a", GUEST, 3, 1_800_000_000_002, database);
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

test("refundTokens restores a failed hop (durable)", async () => {
  const database = await fixture();
  const now = 1_800_080_000_000;
  const key = "guest:refund";
  assert.equal((await takeTokensShared(key, GUEST_PLAN, 1, now, database)).ok, true);
  await refundTokensShared(key, GUEST, 1, now, database);
  const again = await takeTokensShared(key, GUEST, 3, now, database);
  assert.equal(again.ok, true);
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
