import assert from "node:assert/strict";
import { test } from "node:test";
import { holdPromise } from "./held-promise.ts";

function harness(results: (() => Promise<string>)[]) {
  let clock = 0;
  let created = 0;
  const get = holdPromise(() => results[created++]!(), {
    ttlMs: 1000,
    failureMs: 30,
    now: () => clock,
  });
  return { get, created: () => created, advance: (ms: number) => (clock += ms) };
}

const ok = (value: string) => async () => value;
const fail = (message: string) => async () => {
  throw new Error(message);
};

test("a success is created once and held for its TTL", async () => {
  const h = harness([ok("a"), ok("b")]);
  assert.deepEqual(await Promise.all([h.get(), h.get()]), ["a", "a"]);
  h.advance(999);
  assert.equal(await h.get(), "a");
  assert.equal(h.created(), 1);
  h.advance(1);
  assert.equal(await h.get(), "b");
});

test("a failure is replayed during the backoff, then retried", async () => {
  const h = harness([fail("bot wall"), ok("recovered")]);
  await assert.rejects(h.get(), /bot wall/);
  for (let i = 0; i < 10; i++) await assert.rejects(h.get(), /bot wall/);
  assert.equal(h.created(), 1, "ten more callers must not redo the failed work");

  h.advance(30);
  assert.equal(await h.get(), "recovered");
  h.advance(999);
  assert.equal(await h.get(), "recovered", "the recovery gets the full TTL");
  assert.equal(h.created(), 2);
});
