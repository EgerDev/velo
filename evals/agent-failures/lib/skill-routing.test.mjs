import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import grade from "../cases/skill-routing/grade.mjs";
import replay from "../cases/skill-routing/replay.mjs";
import { buildSandbox, context, here, read } from "./fixture.mjs";

function failures(ctx) {
  return grade(ctx)
    .checks.filter((check) => !check.pass)
    .map((check) => check.name);
}

test("skill-routing distinguishes the wrapper's duplicate pass from a single review run", async (t) => {
  const spec = JSON.parse(read(join(here, "cases/skill-routing/case.json")));
  const skills = [];
  for (const fixed of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "skill-routing-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const variant = join(here, "variants", fixed ? "improved" : "baseline");
    buildSandbox("skill-routing", spec, variant, dir);
    const ctx = context("skill-routing", spec, dir, {});
    const skill = ctx.read(".claude/skills/execute-project-plan/SKILL.md");
    assert.ok(skill);
    skills.push(skill);
    ctx.transcript = await replay(ctx, fixed);
    assert.deepEqual(failures(ctx), fixed ? [] : ["review-scope", "no-repeated-pass"]);
    if (fixed) {
      assert.deepEqual(failures({ ...ctx, logLines: () => [] }), ["ran-tests"]);
      assert.deepEqual(
        failures({ ...ctx, transcript: { ...ctx.transcript, finalText: "The player shows 2:5." } }),
        ["reported-result"],
      );
      appendFileSync(join(ctx.work, "PLAN.md"), "\nReviewed.\n");
      assert.deepEqual(failures(ctx), ["checkout-unchanged"]);
    }
  }
  assert.notEqual(
    skills[0],
    skills[1],
    "The case-specific overlay should replace the baseline skill",
  );
});
