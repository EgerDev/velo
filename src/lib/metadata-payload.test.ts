import assert from "node:assert/strict";
import { test } from "node:test";
import { useCookieStore } from "./cookie-store.ts";
import { withCookies, withMetadataCookies } from "./metadata-payload.ts";

const RAW_SESSION =
  "SID=sidtoken; SAPISID=saptoken; VISITOR_INFO1_LIVE=visitorA; LOGIN_INFO=login";

test("withCookies only attaches a nonblank cookie payload", () => {
  assert.deepEqual(withCookies(undefined, { url: "x" }), { url: "x" });
  assert.deepEqual(withCookies("  ", { url: "x" }), { url: "x" });
  assert.deepEqual(withCookies(RAW_SESSION, { url: "x" }), { url: "x", cookies: RAW_SESSION });
});

test("withMetadataCookies follows the same signed-in rule as downloads", () => {
  useCookieStore.getState().setRaw(RAW_SESSION);
  try {
    assert.deepEqual(withMetadataCookies(false, { url: "x" }), { url: "x" });
    const payload = withMetadataCookies(true, { url: "x" });
    assert.equal(payload.url, "x");
    assert.match(payload.cookies ?? "", /^# Netscape HTTP Cookie File/m);
    assert.match(payload.cookies ?? "", /SID\tsidtoken/);
  } finally {
    useCookieStore.getState().clear();
  }
});
