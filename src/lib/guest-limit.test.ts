import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTake } from "./quota-math.ts";
import { GUEST_PLAN } from "./guest-limit.server.ts";
import {
  IP_PLAN,
  META_PLAN,
  USER_PLAN,
  clientIp,
  pruneSpends,
  quotaIdentity,
  readGuestId,
  sharesNetworkCap,
  windowLoad,
} from "./guest-limit.server.ts";

test("pruneSpends drops events at the window edge", () => {
  const now = 100_000;
  const live = pruneSpends(
    [
      { at: now - 600_000, cost: 1 },
      { at: now - 599_999, cost: 2 },
    ],
    now,
    600_000,
  );
  assert.equal(windowLoad(live), 2);
});

test("signed-in plan has a larger window than guests", () => {
  assert.ok(USER_PLAN.windowMax > GUEST_PLAN.windowMax);
  assert.ok(USER_PLAN.capacity > GUEST_PLAN.capacity);
});

test("metadata backstop is separate from the download backstop", () => {
  assert.ok(META_PLAN.windowMax > IP_PLAN.windowMax);
  assert.ok(META_PLAN.capacity >= 50);
});

function withSocket(headers: HeadersInit, ip: string): Request {
  const request = new Request("https://velo.test/api/download", { headers });
  (request as Request & { ip?: string }).ip = ip;
  return request;
}

test("ignores client IP headers and uses the socket", () => {
  const spoofed = withSocket(
    {
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      "x-real-ip": "192.0.2.8",
      "x-vercel-forwarded-for": "198.51.100.7",
      "cf-connecting-ip": "198.51.100.4",
      "cf-ray": "abc-SJC",
    },
    "8.8.8.8",
  );
  const previousVercel = process.env.VERCEL;
  const previousCf = process.env.TRUST_CLOUDFLARE;
  delete process.env.VERCEL;
  delete process.env.TRUST_CLOUDFLARE;
  try {
    assert.equal(clientIp(spoofed), "8.8.8.8");
    assert.equal(clientIp(new Request("https://velo.test/api/download")), "local");
  } finally {
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousCf === undefined) delete process.env.TRUST_CLOUDFLARE;
    else process.env.TRUST_CLOUDFLARE = previousCf;
  }
});

test("trusts x-vercel-forwarded-for only when Vercel sets the platform flag", () => {
  const spoofed = withSocket(
    {
      "x-vercel-forwarded-for": "198.51.100.7, 10.0.0.1",
      "x-real-ip": "192.0.2.8",
    },
    "8.8.8.8",
  );
  const previous = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    assert.equal(clientIp(spoofed), "198.51.100.7");
  } finally {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }
});

test("ignores client-set cf-* headers unless a Cloudflare edge is trusted", () => {
  const spoofed = withSocket(
    {
      "cf-ray": "abc-SJC",
      "cf-connecting-ip": "198.51.100.4",
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
    },
    "8.8.8.8",
  );
  const previous = process.env.TRUST_CLOUDFLARE;
  delete process.env.TRUST_CLOUDFLARE;
  try {
    assert.equal(clientIp(spoofed), "8.8.8.8");
    process.env.TRUST_CLOUDFLARE = "1";
    assert.equal(clientIp(spoofed), "198.51.100.4");
  } finally {
    if (previous === undefined) delete process.env.TRUST_CLOUDFLARE;
    else process.env.TRUST_CLOUDFLARE = previous;
  }
});

test("unverified accounts share the network cap", () => {
  assert.equal(sharesNetworkCap(false, false), true);
  assert.equal(sharesNetworkCap(true, false), true);
  assert.equal(sharesNetworkCap(true, true), false);
});

test("guest identity prefers x-velo-guest over shared NAT IP", () => {
  const a = new Request("https://velo.test/api/builder", {
    headers: { "x-velo-guest": "browser-aaa-123", "x-real-ip": "10.0.0.1" },
  });
  const b = new Request("https://velo.test/api/builder", {
    headers: { "x-velo-guest": "browser-bbb-456", "x-real-ip": "10.0.0.1" },
  });
  const identA = quotaIdentity(a, null);
  const identB = quotaIdentity(b, null);
  assert.equal(identA.key, "guest:browser-aaa-123");
  assert.equal(identB.key, "guest:browser-bbb-456");
  assert.notEqual(identA.key, identB.key);
  assert.equal(readGuestId(a), "browser-aaa-123");
});

test("rejects tiny or junk guest ids so the header cannot be a one-byte bucket", () => {
  const bad = withSocket({ "x-velo-guest": "x", "x-real-ip": "10.0.0.1" }, "8.8.8.8");
  const ident = quotaIdentity(bad, null);
  assert.equal(ident.key, "guest:8.8.8.8");
});

test("signed-in quota keys are unique per person and ignore the shared guest id", () => {
  const req = new Request("https://velo.test/api/builder", {
    headers: { "x-velo-guest": "browser-aaa-123", "x-real-ip": "10.0.0.1" },
  });
  const alice = quotaIdentity(req, "user-alice");
  const bob = quotaIdentity(req, "user-bob");
  const guest = quotaIdentity(req, null);
  assert.equal(alice.key, "user:user-alice");
  assert.equal(bob.key, "user:user-bob");
  assert.equal(guest.key, "guest:browser-aaa-123");
  assert.notEqual(alice.key, bob.key);
  assert.notEqual(alice.key, guest.key);
  assert.equal(alice.signedIn, true);
  assert.equal(guest.signedIn, false);
});

test("expanding one playlist leaves exactly enough burst budget for its full 50-video batch", () => {
  const bucket = { tokens: META_PLAN.capacity, updatedAt: 0, spends: [] };
  assert.equal(applyTake(bucket, META_PLAN, 1, 0).ok, true);
  assert.equal(applyTake(bucket, META_PLAN, 50, 1_000).ok, true);
});
