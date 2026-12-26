import assert from "node:assert/strict";
import { test } from "node:test";
import { oauthMode } from "./oauth-popup.ts";

test("only dev previews can use the popup endpoint", () => {
  assert.equal(oauthMode("abc.grok-sandbox.com", false, true), "popup");
  assert.equal(oauthMode("grok-sandbox.com", false, true), "popup");
  assert.equal(oauthMode("velo.example", true, true), "popup");
  assert.equal(oauthMode("app.velo.dev", false, true), "redirect");
});

test("built frames hand off to top-level login even on a sandbox hostname", () => {
  for (const host of ["velo.grok.me", "abc.grok-sandbox.com", "velo.example"]) {
    assert.equal(oauthMode(host, true, false), "new-tab");
    assert.equal(oauthMode(host, false, false), "redirect");
  }
});
