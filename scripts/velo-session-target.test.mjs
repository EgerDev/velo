import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_VELO_ORIGIN, originOf, pickVeloTab } from "../extensions/velo-session/target.mjs";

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
