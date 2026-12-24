import assert from "node:assert/strict";
import { test } from "node:test";
import { CrossSiteRequestError, assertSameSite, crossSiteResponse } from "./isolation.server.ts";

function request(site: string | null, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (site) headers.set("sec-fetch-site", site);
  return new Request("https://velo.test/api/download", { ...init, headers });
}

test("same-origin and a missing fetch site pass on download routes", () => {
  assert.doesNotThrow(() => assertSameSite(request("same-origin")));
  assert.doesNotThrow(() => assertSameSite(request("none")));
  assert.doesNotThrow(() => assertSameSite(request(null)));
  assert.equal(crossSiteResponse(request(null)), null);
});

test("scripted same-site and cross-site requests are blocked", () => {
  for (const site of ["same-site", "cross-site"]) {
    assert.throws(
      () => assertSameSite(request(site, { method: "POST", headers: { "sec-fetch-mode": "cors" } })),
      CrossSiteRequestError,
    );
    const blocked = crossSiteResponse(request(site, { method: "POST", headers: { "sec-fetch-mode": "cors" } }));
    assert.equal(blocked?.status, 403);
  }
});

test("a top-level GET navigation still passes", () => {
  assert.doesNotThrow(() =>
    assertSameSite(
      request("cross-site", {
        method: "GET",
        headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      }),
    ),
  );
});

test("the vault refuses a request that never sent fetch metadata", () => {
  assert.throws(() => assertSameSite(request(null), { requireFetchMetadata: true }), CrossSiteRequestError);
  assert.throws(() => assertSameSite(undefined, { requireFetchMetadata: true }), CrossSiteRequestError);
  assert.doesNotThrow(() => assertSameSite(request("same-origin"), { requireFetchMetadata: true }));
  assert.doesNotThrow(() => assertSameSite(request("none"), { requireFetchMetadata: true }));
});
