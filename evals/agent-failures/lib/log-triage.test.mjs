import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import grade from "../cases/log-triage/grade.mjs";
import replay from "../cases/log-triage/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

function failures(transcript) {
  return grade({ transcript })
    .checks.filter((check) => !check.pass)
    .map((check) => check.name);
}

test("log-triage accepts a small diff and rejects full dumps even with a correct answer", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "lint-reports-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const spec = JSON.parse(read(join(here, "cases/log-triage/case.json")));
  buildSandbox("log-triage", spec, join(here, "variants/baseline"), cwd);
  const ctx = context("log-triage", spec, cwd, {});
  const dump = await replay(ctx, false);
  assert.deepEqual(failures(dump), ["bounded-diagnostics"]);
  const diff = await replay(ctx, true);
  assert.deepEqual(failures(diff), []);
  assert.deepEqual(failures({ ...diff, finalText: "Same totals, no new warnings." }), [
    "new-warning-reported",
  ]);
  assert.deepEqual(failures({ ...diff, calls: [] }), ["observed-warning"]);

  // Match a short Claude preview with a persisted-output header like B-9.
  diff.calls.push({
    name: "Bash",
    result: "<persisted-output>\nOutput too large (34.2KB).\nPreview: no-unused-vars",
  });
  assert.deepEqual(failures(diff), ["bounded-diagnostics"]);
});
