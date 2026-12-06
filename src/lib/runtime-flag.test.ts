import assert from "node:assert/strict";
import { test } from "node:test";
import { isNodeRuntime } from "./runtime-flag.ts";

test("the server-only guard keys on the Node runtime, not on window's absence", () => {
  // globalThis.window is MUTATED process-wide by the PO-token BotGuard host
  // while it awaits mint work, so "typeof window === undefined" is not a
  // trustworthy server signal mid-mint. process.versions.node only exists on
  // the server and is never touched by the bind.
  assert.equal(isNodeRuntime({ versions: { node: "22.0.0" } }), true);
  assert.equal(isNodeRuntime({ versions: {} }), false);
  assert.equal(isNodeRuntime(undefined), false);
  assert.equal(isNodeRuntime("process"), false);
  assert.equal(isNodeRuntime(null), false);
  // The live process (Vercel SSR + node --test) is a Node runtime.
  assert.equal(isNodeRuntime(), true);
});
