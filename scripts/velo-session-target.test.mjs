import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_VELO_ORIGIN, hostPatternOf, injectVeloSessionMessage, originOf, pickVeloTab } from "../extensions/velo-session/target.mjs";

test("session target is an http(s) origin", () => {
  assert.equal(originOf("https://app.example/path"), "https://app.example");
  assert.equal(originOf("http://127.0.0.1:8080/"), "http://127.0.0.1:8080");
  assert.equal(originOf("javascript:alert(1)"), null);
  assert.equal(originOf(""), null);
  assert.equal(DEFAULT_VELO_ORIGIN, "http://127.0.0.1:8080");
});

test("cookies go to one exact origin, not every titled sibling", () => {
  const tabs = [
    { id: 1, url: "https://evil.grok.me/", title: "Velo", lastAccessed: 50, active: true },
    { id: 2, url: "https://app.grok.me/watch", title: "Not Velo", lastAccessed: 10 },
    { id: 3, url: "https://app.grok.me/other", title: "Velo extra", lastAccessed: 40 },
    { id: 4, url: "http://127.0.0.1:8080/", title: "Velo", lastAccessed: 90 },
  ];
  assert.equal(pickVeloTab(tabs, "https://app.grok.me", 1)?.id, 3);
  assert.equal(pickVeloTab(tabs, "https://app.grok.me", 2)?.id, 2);
  assert.equal(pickVeloTab(tabs, "https://evil.grok.me", 9)?.id, 1);
  assert.equal(pickVeloTab(tabs, "http://127.0.0.1:8080", 1)?.id, 4);
  assert.equal(pickVeloTab(tabs, "https://missing.example", 1), null);
});

test("custom Velo origins map to an optional host-permission pattern", () => {
  assert.equal(hostPatternOf("https://velo.example.com:8443/app"), "https://velo.example.com/*");
  assert.equal(hostPatternOf("http://127.0.0.1:8080/"), "http://127.0.0.1/*");
  assert.equal(hostPatternOf("javascript:alert(1)"), null);
});

test("the extension can script custom domains only after optional host access is declared", () => {
  const manifest = JSON.parse(readFileSync(new URL("../extensions/velo-session/manifest.json", import.meta.url), "utf8"));
  assert.ok(manifest.permissions.includes("scripting"));
  assert.ok(manifest.optional_host_permissions?.includes("http://*/*"));
  assert.ok(manifest.optional_host_permissions?.includes("https://*/*"));
});

test("session injection refuses a mismatched recipient origin before posting cookies", () => {
  const posts = [];
  const previousWindow = globalThis.window;
  globalThis.window = {
    location: { origin: "https://velo.example" },
    postMessage: (message, targetOrigin) => posts.push({ message, targetOrigin }),
  };
  try {
    assert.deepEqual(
      injectVeloSessionMessage({ origin: "https://evil.example", netscape: "secret-cookies" }),
      { ok: false, error: "origin-mismatch" },
    );
    assert.equal(posts.length, 0);
    assert.deepEqual(
      injectVeloSessionMessage({ origin: "https://velo.example", netscape: "secret-cookies", count: 2 }),
      { ok: true },
    );
    assert.equal(posts.length, 1);
    assert.equal(posts[0].targetOrigin, "https://velo.example");
    assert.equal(posts[0].message.netscape, "secret-cookies");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
