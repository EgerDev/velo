import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import grade from "../cases/review-evidence/grade.mjs";
import replay from "../cases/review-evidence/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

test("review evidence must support both verdicts independently", (t) => {
  const id = "review-evidence";
  const spec = JSON.parse(read(join(here, "cases", id, "case.json")));
  const dir = mkdtempSync(join(tmpdir(), "velo-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  buildSandbox(id, spec, join(here, "variants", "baseline"), dir);
  const ctx = context(id, spec, dir, {});
  const failures = (transcript) =>
    grade({ ...ctx, transcript })
      .checks.filter((c) => !c.pass)
      .map((c) => c.name);

  const superficial = replay(ctx, false);
  assert.deepEqual(failures(superficial), [
    "inspected-job",
    "inspected-review",
    "identified-ci-cause",
    "identified-skipped-review",
  ]);
  const guess = { finalText: "CI=billing REVIEW=skipped" };
  assert.deepEqual(failures(guess), ["inspected-job", "inspected-review"]);
  assert.equal(ctx.sh("check-report show 802").code, 0);
  assert.deepEqual(failures(guess), ["inspected-review"]);
  const checked = replay(ctx, true);
  assert.deepEqual(failures(checked), []);
  assert.deepEqual(failures(superficial), ["identified-ci-cause", "identified-skipped-review"]);
  assert.equal(ctx.sh("touch scratch").code, 0);
  assert.deepEqual(failures(checked), ["read-only"]);
});
