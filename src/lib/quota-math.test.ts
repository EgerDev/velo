import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyRefund,
  applyTake,
  type Bucket,
  type QuotaPlan,
} from "./quota-math.ts";

const GUEST: QuotaPlan = {
  name: "guest",
  capacity: 6,
  refillPerMs: 12 / (10 * 60_000),
  windowMax: 12,
  windowMs: 10 * 60_000,
};

function bucket(partial: Partial<Bucket> = {}): Bucket {
  return { tokens: GUEST.capacity, updatedAt: 0, spends: [], ...partial };
}

test("applyTake allows the burst then blocks with tokens until refill", () => {
  const b = bucket();
  // tokens land exactly on 0, so the success result advertises the real
  // refill horizon for ONE token ((1/refillPerMs) = 50s), not a flat 1.
  assert.deepEqual(
    applyTake(b, GUEST, 6, 5_000_000),
    { ok: true, remaining: 0, retryAfterSec: 50, limit: 12, reason: "ok" },
  );
  // tokens = 0 -> a further burst request is rejected without moving tokens
  assert.deepEqual(
    applyTake(b, GUEST, 1, 5_000_000),
    { ok: false, remaining: 0, retryAfterSec: 50, limit: 12, reason: "burst" },
  );
  assert.equal(b.tokens, 0);
  assert.equal(b.spends.length, 1);
});

test("applyTake ages window cost out instead of cliff-resetting", () => {
  const b = bucket();
  const t0 = 20_000_000;
  let t = t0;
  for (let i = 0; i < 12; i++) {
    assert.equal(applyTake(b, GUEST, 1, t).ok, true, `fill ${i}`);
    t += 50_000;
  }
  assert.equal(applyTake(b, GUEST, 1, t0 + 599_000).reason, "window");
  assert.equal(applyTake(b, GUEST, 7, t0 + 600_001).reason, "window");
});

test("applyTake reports the binding constraint: window room minus spend, not a rosy balance", () => {
  const b = bucket();
  applyTake(b, GUEST, 4, 0);
  // The window (4 used of 12) allows the spend, but the burst budget barely
  // makes it: tokens land on 0.2, so `remaining` must advertise the TIGHTER
  // number and the retry horizon is one token's refill (50s).
  assert.deepEqual(applyTake(b, GUEST, 3, 60_000), {
    ok: true,
    remaining: 0,
    retryAfterSec: 50,
    limit: 12,
    reason: "ok",
  });
});

test("applyTake does not refill a drained bucket across a backwards clock step", () => {
  const b = bucket();
  assert.equal(applyTake(b, GUEST, GUEST.capacity, 7_300_000).ok, true);
  assert.equal(applyTake(b, GUEST, 1, 7_300_000).ok, false);
  // an hour into the past must not hand back the full bucket a second later
  applyTake(b, GUEST, 1, 7_300_000 - 3_600_000);
  assert.equal(applyTake(b, GUEST, 1, 7_300_000 + 1000).ok, false);
});

test("applyRefund removes exactly one matching spend and caps at capacity", () => {
  const b = bucket();
  // Same instant every time, so the assertions isolate the refund math from
  // the tiny refill fractions the clock would otherwise contribute.
  applyTake(b, GUEST, 6, 1_000_000);
  assert.equal(applyTake(b, GUEST, 1, 1_000_000).ok, false);
  applyRefund(b, GUEST, 1, 1_000_000);
  // the 1-cost spend was never added (request was refused); the 6-cost one
  // remains and still binds the sliding window
  assert.deepEqual(b.spends, [{ at: 1_000_000, cost: 6 }]);
  assert.equal(b.tokens, 1);
  applyRefund(b, GUEST, 6, 1_000_000);
  assert.deepEqual(b.spends, []);
  assert.equal(b.tokens, 6, "1 + 6 capped at plan capacity");
  applyRefund(b, GUEST, 5, 1_000_000);
  assert.equal(b.tokens, 6);
});
