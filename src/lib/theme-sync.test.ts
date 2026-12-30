import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveEffectiveTheme } from "./theme-sync.ts";

test("resolveEffectiveTheme honors explicit light/dark and follows system preference", () => {
  assert.equal(resolveEffectiveTheme("light", true), "light");
  assert.equal(resolveEffectiveTheme("dark", false), "dark");
  assert.equal(resolveEffectiveTheme("landscape", false), "dark");
  assert.equal(resolveEffectiveTheme("landscape", true), "dark");
  assert.equal(resolveEffectiveTheme("system", true), "dark");
  assert.equal(resolveEffectiveTheme("system", false), "light");
});
