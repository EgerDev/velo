import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTabProgressTitle } from "./completion-feedback.ts";

test("formatTabProgressTitle formats active percentage & counts and restores base title when idle", () => {
  assert.equal(formatTabProgressTitle({ baseTitle: "Velo", active: false, percent: 50 }), "Velo");
  assert.equal(formatTabProgressTitle({ baseTitle: "Velo", active: true, percent: 42.6 }), "[43%] Velo");
  assert.equal(
    formatTabProgressTitle({ baseTitle: "Velo", active: true, percent: 75, completed: 3, total: 4 }),
    "[75% · 3/4] Velo",
  );
  assert.equal(formatTabProgressTitle({ baseTitle: "Velo", active: true, percent: 150 }), "[100%] Velo");
});
