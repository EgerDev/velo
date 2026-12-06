import assert from "node:assert/strict";
import { test } from "node:test";
import { GUEST_PLAN } from "./guest-limit.server.ts";
import {
  IP_PLAN,
  META_PLAN,
  USER_PLAN,
  clientIp,
  pruneSpends,
  quotaIdentity,
  readGuestId,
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
});

test("reads client IP from platform headers, not the leftmost spoofable hop", () => {
  const spoofed = new Request("https://velo.test/api/download", {
    headers: {
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
      "cf-connecting-ip": "198.51.100.4",
    },
  });
  assert.equal(clientIp(spoofed), "10.0.0.1");
  const forwarded = new Request("https://velo.test/api/download", {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
  });
  assert.equal(clientIp(forwarded), "10.0.0.1");
  const real = new Request("https://velo.test/api/download", {
    headers: { "x-real-ip": "192.0.2.8", "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
  });
  assert.equal(clientIp(real), "192.0.2.8");
});

test("ignores client-set cf-* headers unless a Cloudflare edge is trusted", () => {
  const spoofed = new Request("https://velo.test/api/download", {
    headers: {
      "cf-ray": "abc-SJC",
      "cf-connecting-ip": "198.51.100.4",
      "x-forwarded-for": "203.0.113.9, 10.0.0.1",
    },
  });
  // Default (no Cloudflare in front): cf-* is attacker-settable, so it must not
  // win over the platform-appended last hop — otherwise the per-IP backstop key
  // is rotatable and the guest cap is defeated.
  assert.equal(clientIp(spoofed), "10.0.0.1");

  const previous = process.env.TRUST_CLOUDFLARE;
  process.env.TRUST_CLOUDFLARE = "1";
  try {
    assert.equal(clientIp(spoofed), "198.51.100.4");
  } finally {
    if (previous === undefined) delete process.env.TRUST_CLOUDFLARE;
    else process.env.TRUST_CLOUDFLARE = previous;
  }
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
  const bad = new Request("https://velo.test/api/builder", {
    headers: { "x-velo-guest": "x", "x-real-ip": "10.0.0.1" },
  });
  const ident = quotaIdentity(bad, null);
  assert.equal(ident.key, "guest:10.0.0.1");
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
